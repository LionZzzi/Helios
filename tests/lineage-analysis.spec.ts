import { expect, test } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'
import { fieldGraph, traceField } from '../src/lineage/fields'
import { impact, impactCsv } from '../src/lineage/impact'
import { compare, diagramSvg, snapshot, importRuns } from '../src/lineage/exchange'
import { mapView } from '../src/lineage/views'
import { neighborhood } from '../src/lineage/layout'
import type { DiagramNode } from '../src/lineage/model'

for (const dialect of ['mysql', 'postgres'] as const) {
  test(dialect + ' 写入版本不倒流，追加继承原来源', () => {
    const a = 'INSERT INTO staging (amount) SELECT amount FROM batch_a;'
    const b = 'INSERT INTO staging (amount) SELECT amount FROM batch_b;'
    const report = 'INSERT INTO report (total) SELECT SUM(amount) FROM staging;'
    for (const [sql, expected] of [
      [a + report + b, ['batch_a']],
      [a + b + report, ['batch_a', 'batch_b']],
    ] as const) {
      const { nodes } = analyze(sql, dialect)
      const graph = fieldGraph(nodes)
      const trace = traceField(graph, graph.find(nodes.find((n) => n.name === 'report')!.id, 'total')!)
      expect(
        nodes
          .filter((n) => n.name.startsWith('batch_') && [...trace.rows].some((r) => r.nodeId === n.id))
          .map((n) => n.name),
      ).toEqual(expected)
    }
    const { nodes } = analyze('SELECT x FROM a; INSERT INTO a(x) SELECT y FROM b;', dialect)
    const g = fieldGraph(nodes)
    expect([...traceField(g, g.find(nodes[0].id, 'x')!).rows].map(g.label)).not.toContain('b.y')
  })
  test(dialect + ' 条件与值来源分开，可按方向列出间接影响', () => {
    const sql =
      'SELECT c.city,\n SUM(o.amount) AS revenue, COUNT(*) AS n\nFROM orders o JOIN customers c ON o.cid=c.id\nWHERE o.status=1 GROUP BY c.city'
    const { nodes, edges } = analyze(sql, dialect)
    const g = fieldGraph(nodes)
    expect(g.links).toHaveLength(2)
    const status = g.find(nodes.find((n) => n.name === 'orders')!.id, 'status')!
    const rows = impact(nodes, edges, g, status.nodeId, status, 'down', 1)
    expect(rows.find((r) => r.name === '查询结果.revenue')?.reason).toContain('WHERE')
    expect(rows.find((r) => r.name === '查询结果.n')?.reason).toContain('WHERE')
    expect(g.influences.find((i) => i.source === status)?.condition.range?.line).toBe(4)
    const range = nodes[0].fields[1].ranges![0]
    expect(sql.slice(range.from, range.to)).toBe('SUM(o.amount) AS revenue')
    const full = fieldGraph(nodes, true)
    expect(full.down.get(full.find(status.nodeId, 'status')!)).toHaveLength(3)
    expect(nodes[0].fields[2].transformation).toBe('行数统计')
    const expr = analyze(
      'SELECT CASE WHEN enabled=1 THEN amount ELSE 0 END AS paid, SUM(amount) OVER(PARTITION BY city ORDER BY created) AS total FROM orders',
      dialect,
    )
    expect(expr.nodes[0].fields.map((f) => f.sources.map((s) => s.column))).toEqual([
      ['amount'],
      ['amount'],
    ])
    expect(fieldGraph(expr.nodes).influences.map((i) => i.condition.role)).toEqual([
      'CASE',
      'WINDOW',
      'WINDOW',
    ])
  })
  test(dialect + ' 逐句恢复保留前后结果与原文位置', () => {
    const sql = "-- 注释 ;\nSELECT 'a;b' AS textval; /* ; */ SELECT * FROM ;\nSELECT amount FROM orders"
    const { nodes, warnings, statements } = analyze(sql, dialect)
    expect(statements).toHaveLength(3)
    expect(warnings.join()).toContain('第 2 句')
    expect(nodes.find((n) => n.name === '查询结果 2')!.fields[0].ranges![0].line).toBe(3)
  })
  test(dialect + ' 更新与删除按修改前的表读取，并传播未改动列', () => {
    const { nodes } = analyze(
      'UPDATE orders SET amount=cost*2 WHERE id>1; DELETE FROM orders WHERE canceled=1; SELECT amount,city FROM orders',
      dialect,
    )
    const graph = fieldGraph(nodes)
    const result = nodes.find((n) => n.kind === 'result')!
    const inputs = (name: string) =>
      [...traceField(graph, graph.find(result.id, name)!).rows].map(graph.label)
    expect(inputs('amount')).toContain('orders · 初始.cost')
    expect(inputs('amount')).toContain('orders · 初始.amount')
    expect(inputs('city')).toContain('orders · 初始.city')
    expect(nodes.filter((n) => n.write).map((n) => n.write)).toEqual(['UPDATE', 'DELETE'])
  })
}
test('目录冲突保留静态依据，但不沿未匹配列继续跳转', () => {
  const { nodes, edges } = analyze('SELECT o.amunt AS revenue, o.amount AS actual FROM orders o', 'mysql')
  const table = nodes[1] as DiagramNode
  table.metadata = { kind: 'table', dependencies: [], columns: [{ name: 'amount', ty: 'int' }] }
  const graph = fieldGraph(nodes)
  expect(graph.links.map((l) => l.unverified)).toEqual([true, false])
  const from = graph.find(table.id, 'amunt')!
  expect(from.issue).toBe('目录未匹配')
  expect(graph.down.has(from)).toBe(false)
  expect(impact(nodes, edges, graph, table.id, from, 'down', 2)).toEqual([])
})
test('视图映射要求明确 SQL 及可见输入，星号按列位置展开', () => {
  const columns = [
    { name: 'amount', ty: 'int' },
    { name: 'status', ty: 'int' },
  ]
  const source: DiagramNode = {
    id: 'db',
    name: 'orders',
    kind: 'table',
    fields: [],
    metadata: { kind: 'table', columns, dependencies: [] },
  }
  const view: DiagramNode = {
    id: 'view',
    name: 'paid',
    kind: 'view',
    fields: [],
    metadata: {
      kind: 'view',
      columns: [{ name: 'money', ty: 'int' }, columns[1]],
      dependencies: [{ schema: 'public', name: 'orders' }],
    },
  }
  const parsed = analyze('SELECT * FROM orders WHERE status=1', 'postgres')
  expect(mapView(view, [], parsed)).toBe(false)
  expect(mapView(view, [source], parsed)).toBe(true)
  const graph = fieldGraph([source, view])
  expect(graph.up.get(graph.find('view', 'money')!)).toEqual([graph.find('db', 'amount')])
  expect(graph.influences.some((i) => i.condition.role === 'WHERE')).toBe(true)
})
test('大图限制只影响显示，完整清单可查找与导出', () => {
  const { nodes, edges } = analyze(
    Array.from({ length: 16 }, (_, i) => 'SELECT id FROM store_' + i).join(' UNION ALL '),
    'mysql',
  )
  expect(neighborhood(nodes, edges, nodes[0].id, 1, 4).nodes).toHaveLength(5)
  const rows = impact(nodes, edges, fieldGraph(nodes), nodes[0].id, undefined, 'up', 1)
  expect(rows).toHaveLength(16)
  expect(impactCsv(rows, '=bad', 'up', '本地')).toContain("'=bad")
  expect(impactCsv(rows, '收入', 'up', '本地')).toContain('store_15')
})
test('快照识别公式变化，SVG 对名称进行转义，运行事件只采用明确映射', () => {
  function snap(sql: string) {
    const { nodes, edges } = analyze(sql, 'mysql')
    return snapshot(nodes, edges, fieldGraph(nodes), '测试')
  }
  const diff = compare(snap('SELECT x*2 AS y FROM t'), snap('SELECT x AS y FROM t'))
  expect(diff.added.join()).toContain('* 2')
  expect(diff.removed.join()).toContain('查询结果.y')
  const source = { namespace: 'warehouse', name: 'a<b' }
  const result = importRuns({
    eventTime: '2026-01-10T12:00:00Z',
    eventType: 'COMPLETE',
    job: { namespace: 'airflow', name: 'daily' },
    run: { runId: 'test' },
    inputs: [source],
    outputs: [
      {
        namespace: 'dashboard',
        name: 'sales',
        facets: {
          columnLineage: {
            fields: {
              total: {
                inputFields: [
                  { ...source, field: 'amount' },
                  {
                    ...source,
                    field: 'status',
                    transformations: [{ type: 'INDIRECT', subtype: 'FILTER' }],
                  },
                ],
              },
            },
          },
        },
      },
    ],
  })
  expect(result.edges).toHaveLength(2)
  expect(fieldGraph(result.nodes).links).toHaveLength(1)
  expect(fieldGraph(result.nodes, true).links.map((l) => l.role)).toEqual([undefined, 'WHERE'])
  expect(diagramSvg(result.nodes, result.edges)).toContain('a&lt;b')
  expect(() => importRuns({ eventType: 'START' })).toThrow()
})

test('更新整列、部分更新以及删除后的输出保留正确版本', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    const all = analyze('UPDATE t SET x=price; SELECT x FROM t', dialect)
    const partial = analyze('UPDATE t SET x=price WHERE 1=0; SELECT x FROM t', dialect)
    expect(all.nodes[0].fields[0].sources.map((s) => s.column)).toEqual(['price'])
    expect(partial.nodes[0].fields[0].sources.map((s) => s.column)).toContain('x')
  }
})
test('反查 CTE 引用能定位别名，带注释的语句偏移与原文一致', () => {
  const sql =
    '-- 预览;\nWITH daily AS (SELECT amount AS total FROM orders)\nSELECT SUM(d.total) AS revenue FROM daily d'
  for (const dialect of ['mysql', 'postgres'] as const) {
    const { nodes } = analyze(sql, dialect)
    const field = nodes.find((n) => n.name === 'daily')!.fields[0]
    const location = field.references![0]
    expect(sql.slice(location.from, location.to)).toContain('total')
    expect(location.line).toBe(3)
  }
})
