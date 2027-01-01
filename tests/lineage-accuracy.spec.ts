import { test, expect } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'
import { fieldGraph } from '../src/lineage/fields'
import { impact } from '../src/lineage/impact'
import type { DiagramNode, LineageDialect } from '../src/lineage/model'
import { snapshot, compare, importRuns } from '../src/lineage/exchange'

function inspect(sql: string, dialect: LineageDialect, schema: Record<string, string[]> = {}) {
  const result = analyze(sql, dialect)
  const nodes: DiagramNode[] = result.nodes.map((node) =>
    schema[node.name]
      ? {
          ...node,
          metadata: {
            kind: 'table',
            dependencies: [],
            columns: schema[node.name].map((name) => ({ name, ty: 'int' })),
          },
        }
      : node,
  )
  const graph = fieldGraph(nodes)
  function walk(name: string, column: string, direction: 'up' | 'down' = 'up') {
    const id = nodes.find((n) => n.name === name)!.id
    const active = graph.find(id, column)!
    expect(active).toBeTruthy()
    return impact(nodes, result.edges, graph, id, active, direction, 100).map((r) => r.name)
  }
  return { ...result, nodes, graph, walk }
}

for (const dialect of ['mysql', 'postgres'] as const) {
  test(dialect + ' 省略 INSERT 目标列按目录顺序匹配，未知顺序不产生同名路径', () => {
    const sql = 'INSERT INTO dest SELECT b, a FROM src; SELECT a FROM dest'
    expect(inspect(sql, dialect).walk('查询结果', 'a')).not.toContain('src.a')
    const schema = { src: ['a', 'b'], dest: ['a', 'b'] }
    expect(inspect(sql, dialect, schema).walk('查询结果', 'a')).toEqual(['dest.a', 'src.b'])
    expect(
      inspect('INSERT INTO dest SELECT * FROM src; SELECT a FROM dest', dialect, {
        ...schema,
        src: ['b', 'a'],
      }).walk('查询结果', 'a'),
    ).toEqual(['dest.a', 'src.b'])
    expect(
      inspect('INSERT INTO dest(a) SELECT a FROM old_rows; ' + sql, dialect, schema).walk('查询结果', 'a'),
    ).toEqual(expect.arrayContaining(['old_rows.a', 'src.b']))
  })
}

test('全量清空切断旧值，条件删除或限量删除仍保留旧来源', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    const run = (reset: string) =>
      inspect(
        'INSERT INTO staging(amount) SELECT amount FROM batch_a; ' +
          reset +
          '; INSERT INTO staging(amount) SELECT amount FROM batch_b; SELECT amount FROM staging',
        dialect,
      )
    for (const reset of ['DELETE FROM staging', 'TRUNCATE TABLE staging']) {
      const result = run(reset)
      expect(result.warnings).toEqual([])
      expect(result.walk('查询结果', 'amount').filter((n) => n.startsWith('batch_'))).toEqual([
        'batch_b.amount',
      ])
      expect(result.nodes.map((n) => n.write)).toContain(reset.split(' ')[0])
    }
    expect(run('DELETE FROM staging WHERE amount=0').walk('查询结果', 'amount')).toContain('batch_a.amount')
    if (dialect === 'mysql')
      expect(run('DELETE FROM staging LIMIT 1').walk('查询结果', 'amount')).toContain('batch_a.amount')
  }
})

test('跨层 COUNT(*) 追踪行集条件，不把普通投影或另一聚合的筛选当成取值', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    const g = inspect(
      "WITH paid AS (SELECT amount FROM orders WHERE status='paid'), p AS (SELECT amount FROM paid) SELECT COUNT(*) AS n FROM p",
      dialect,
    )
    expect(g.walk('orders', 'status', 'down')).toContain('查询结果.n')
    expect(g.walk('查询结果', 'n')).not.toContain('orders.amount')
    expect(g.graph.links.filter((l) => l.target.name === 'n')).toHaveLength(0)
  }
  const f = inspect(
    'SELECT SUM(amount) FILTER (WHERE status=1) AS paid, SUM(amount) AS total FROM orders',
    'postgres',
  )
  expect(f.graph.links.map((l) => l.source.name)).toEqual(['amount', 'amount'])
  expect(f.walk('orders', 'status', 'down')).toEqual(['查询结果.paid'])
})

test('快照区分筛选值、比较符和 JOIN 方式，忽略空白与旧快照缺少的口径', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    const snap = (join = 'JOIN', cond = "o.status='paid'") => {
      const g = inspect(
        'SELECT SUM(o.amount) AS revenue FROM orders o ' +
          join +
          ' customers c ON o.cid=c.id WHERE ' +
          cond,
        dialect,
      )
      return snapshot(g.nodes, g.edges, g.graph, '脚本')
    }
    const now = snap()
    expect(compare(snap('JOIN', "o.status='refunded'"), now).added.join()).toContain('refunded')
    expect(compare(snap('LEFT JOIN'), now).added.join()).toContain('LEFT JOIN')
    expect(compare(snap('JOIN', "o.status <> 'paid'"), now).removed.length).toBeGreaterThan(0)
    expect(compare(snap('JOIN', "o.status =   'paid'"), now).added).toEqual([])
    expect(compare(now, { format: now.format, relations: now.relations })).toMatchObject({
      added: [],
      removed: [],
    })
  }
})

test('逐层展开 CTE 和 JOIN 的通配符，只在目录完整时接受唯一候选', () => {
  for (const dialect of ['mysql', 'postgres'] as const) {
    const schema = { orders: ['id', 'amount'], customers: ['id', 'city'] }
    const cte = inspect(
      'WITH a AS (SELECT * FROM orders), b AS (SELECT * FROM a) SELECT amount FROM b',
      dialect,
      schema,
    )
    expect(cte.walk('查询结果', 'amount')).toEqual(['b.amount', 'a.amount', 'orders.amount'])
    const joined = inspect('SELECT * FROM orders JOIN customers USING(id)', dialect, schema)
    expect(joined.walk('查询结果', 'id').sort()).toEqual(['customers.id', 'orders.id'])
    expect(joined.walk('查询结果', 'city')).toEqual(['customers.city', 'orders.id', 'customers.id'])
    const sql = 'SELECT amount FROM orders o JOIN customers c ON o.id=c.id'
    expect(inspect(sql, dialect, schema).walk('查询结果', 'amount')).toEqual([
      'orders.amount',
      'orders.id',
      'customers.id',
    ])
    expect(inspect(sql, dialect, { orders: ['amount'] }).walk('查询结果', 'amount')).not.toContain(
      'orders.amount',
    )
  }
})

test('清空后附带 RETURNING 不会让旧行重新成为来源，别名星号能在离线时按目标列定位', () => {
  const script =
    'INSERT INTO staging(amount) SELECT amount FROM previous_rows; DELETE FROM staging RETURNING amount; INSERT INTO staging(amount) SELECT amount FROM current_rows; SELECT amount FROM staging'
  const result = inspect(script, 'postgres')
  expect(result.walk('查询结果', 'amount')).not.toContain('previous_rows.amount')
  expect(result.warnings.join()).toContain('RETURNING')
  const target = analyze(
    'INSERT INTO dest(total) SELECT * FROM (SELECT amount FROM orders) q',
    'mysql',
  ).nodes.find((n) => n.name === 'dest')
  expect(target?.fields[0].name).toBe('total')
})

test('运行事件按作业和运行核对输入、整表筛选和列映射，保留数据集命名空间', () => {
  const input = { name: 'orders', namespace: 'warehouse' }
  const base = {
    job: { namespace: 'scheduler', name: 'daily' },
    run: { runId: 'run-a' },
    eventTime: '2026-12-31T08:00:00Z',
  }
  const graph = importRuns([
    { ...base, eventType: 'START', inputs: [input] },
    {
      ...base,
      eventType: 'COMPLETE',
      outputs: [
        {
          namespace: 'mart',
          name: 'revenue',
          facets: {
            columnLineage: {
              fields: { total: { inputFields: [{ ...input, field: 'amount' }] } },
              dataset: [
                { ...input, field: 'status', transformations: [{ type: 'INDIRECT', subtype: 'FILTER' }] },
              ],
            },
          },
        },
      ],
    },
  ])
  const { nodes, edges } = graph
  const f = fieldGraph(nodes)
  const dest = nodes.find((n) => n.name === 'revenue')!
  const all = impact(nodes, edges, f, dest.id, f.find(dest.id, 'total'), 'up', 10)
  expect(all.map((r) => r.name).sort()).toEqual(['warehouse.orders.amount', 'warehouse.orders.status'])
  expect(all.every((r) => r.origin.includes('run-a'))).toBe(true)
  expect(all.find((r) => r.name.endsWith('status'))!.reason).toContain('WHERE')
})
