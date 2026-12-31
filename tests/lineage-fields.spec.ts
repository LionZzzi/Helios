import { expect, test } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'
import { fieldGraph, traceField } from '../src/lineage/fields'
import { layoutGraph, fieldCenter } from '../src/lineage/layout'
import type { DiagramNode } from '../src/lineage/model'

for (const dialect of ['mysql', 'postgres'] as const) {
  test(`${dialect} 递归 CTE 的同列引用保留计算，取值只追溯到外部输入`, () => {
    const { nodes, edges, warnings } = analyze(
      `WITH RECURSIVE tree(id, path, depth) AS (
        SELECT id, name, 1 FROM categories
        UNION ALL
        SELECT c.id, CONCAT(t.path, c.name), t.depth + 1
        FROM children c JOIN tree t ON c.parent_id = t.id
      ) SELECT path, depth FROM tree`,
      dialect,
    )
    expect(warnings).toEqual([])
    expect(edges).toHaveLength(3)
    const graph = fieldGraph(nodes)
    const tree = nodes.find((n) => n.kind === 'cte')!
    const path = graph.find(tree.id, 'path')!
    const depth = graph.find(tree.id, 'depth')!
    expect(path.pending).toBeFalsy()
    expect(depth.pending).toBeFalsy()
    expect(graph.up.get(path)?.map(graph.label)).toEqual(['categories.name', 'children.name'])
    expect(graph.up.has(depth)).toBe(false)
    expect(graph.expression(depth)).toMatch(/1 UNION ALL .*depth.*\+ 1/)
    expect(tree.conditions?.map((c) => c.column)).toEqual(['parent_id', 'id'])
  })

  test(`${dialect} 字段连线保留别名和转换，追踪单列不串到同表其他字段`, () => {
    const { nodes, edges } = analyze(
      `WITH sales AS (SELECT customer_id, SUM(amount) AS total FROM paid_orders GROUP BY customer_id)
       SELECT c.city, SUM(s.total) AS revenue FROM sales s JOIN customers c ON c.id = s.customer_id
       GROUP BY c.city`,
      dialect,
    )
    const graph = fieldGraph(nodes)
    const row = (table: string, column: string) =>
      graph.rows.get(nodes.find((n) => n.name === table)!.id)!.find((r) => r.name === column)!
    const amount = row('paid_orders', 'amount')
    const total = row('sales', 'total')
    const revenue = row('查询结果', 'revenue')
    expect(graph.links).toHaveLength(4)
    for (const start of [amount, total, revenue]) {
      const traced = traceField(graph, start)
      expect(traced.rows).toEqual(new Set([amount, total, revenue]))
      expect(traced.links.size).toBe(2)
    }
    const layout = layoutGraph(nodes, edges, graph)
    for (const { edge, d } of layout.paths) {
      const a = layout.nodes.find((v) => v.node.id === edge.from)!
      const b = layout.nodes.find((v) => v.node.id === edge.to)!
      expect(d).toContain(` ${a.y + fieldCenter(edge.source!.index)} C`)
      expect(d.endsWith(` ${b.y + fieldCenter(edge.target!.index)}`)).toBe(true)
    }
  })
}

test('递归分支引用上一层的其他输出列时，不把来源当作已核实', () => {
  const { nodes, warnings } = analyze(
    'WITH RECURSIVE r(a, b) AS (SELECT x, y FROM t UNION ALL SELECT b, a FROM r) SELECT a FROM r',
    'mysql',
  )
  expect(warnings).toContain('未展开自引用关系')
  const cte = nodes.find((n) => n.kind === 'cte')!
  expect(fieldGraph(nodes).find(cte.id, 'a')?.pending).toBe(true)
})

test('按字段序号区分同名输出，支持多来源和多层写入', () => {
  const { nodes } = analyze(
    `CREATE VIEW v AS SELECT qty * price AS cost FROM items;
     INSERT INTO summary (total) SELECT cost FROM v;
     SELECT a.total AS x, b.id AS x FROM summary a JOIN other b ON a.total = b.total`,
    'mysql',
  )
  const graph = fieldGraph(nodes)
  const output = graph.rows.get(nodes.find((n) => n.kind === 'result')!.id)!
  expect(output.map((r) => r.name)).toEqual(['x', 'x'])
  expect(traceField(graph, output[0]).links.size).toBe(4)
  expect(traceField(graph, output[1]).links.size).toBe(1)
})

test('待定字段、常量、COUNT(*) 和仅用于连接的字段不生成映射', () => {
  const { nodes } = analyze('SELECT id, 42 AS num, COUNT(*) AS n FROM a JOIN b ON a.id = b.id', 'mysql')
  const graph = fieldGraph(nodes)
  expect(graph.links).toEqual([])
  expect(graph.rows.get(nodes.find((n) => n.kind === 'result')!.id)![0].pending).toBe(true)
})

test('已知的 CTE 输出可以离线展开，点击分支不会追到姐妹字段', () => {
  const { nodes } = analyze(
    'WITH v AS (SELECT amount AS original, amount * 2 AS doubled FROM orders) SELECT * FROM v',
    'postgres',
  )
  const graph = fieldGraph(nodes)
  const output = graph.rows.get(nodes.find((n) => n.kind === 'result')!.id)!
  expect(output.map((r) => r.name)).toEqual(['original', 'doubled'])
  expect(graph.links.filter((e) => e.origin)).toHaveLength(0)
  expect(graph.links).toHaveLength(4)
  const trace = traceField(graph, output[1])
  expect(trace.links.size).toBe(2)
  expect(trace.rows.has(output[0])).toBe(false)
})

test('子查询同名输出无法唯一匹配时保持待定，UNION 保留全部确定分支', () => {
  const duplicate = analyze('SELECT q.x FROM (SELECT a AS x, b AS x FROM t) q', 'mysql')
  const result = duplicate.nodes.find((n) => n.kind === 'result')!
  const graph = fieldGraph(duplicate.nodes)
  expect(graph.links.some((e) => e.to === result.id)).toBe(false)
  expect(graph.rows.get(result.id)![0].pending).toBe(true)
  const { nodes } = analyze('SELECT a AS x FROM t UNION ALL SELECT b FROM u', 'mysql')
  expect(fieldGraph(nodes).links.map((e) => [e.source.name, e.target.name])).toEqual([
    ['a', 'x'],
    ['b', 'x'],
  ])
})

test('元数据展开单个表的通配符，视图依赖不推断同名字段，静态结果保持独立', () => {
  const { nodes, edges } = analyze('SELECT v.* FROM v', 'mysql')
  const view = nodes.find((n) => n.name === 'v')!
  const columns = ['id', 'amount', 'status'].map((name) => ({ name, ty: 'int' }))
  const upstream: DiagramNode = {
    name: 'orders',
    id: 'db',
    kind: 'table',
    fields: [],
    origin: 'database',
    metadata: { kind: 'table', columns, dependencies: [] },
  }
  const enriched: DiagramNode[] = nodes.map((n) =>
    n.id === view.id
      ? { ...n, metadata: { kind: 'view', columns, dependencies: [{ name: 'orders', schema: 'public' }] } }
      : n,
  )
  enriched.push(upstream)
  const graph = fieldGraph(enriched)
  expect(graph.links.map((e) => [e.source.name, e.target.name, e.origin])).toEqual(
    columns.map(({ name }) => [name, name, 'database']),
  )
  expect(graph.links.some((e) => e.from === 'db')).toBe(false)
  const layout = layoutGraph(enriched, [...edges, { from: 'db', to: view.id, origin: 'database' }], graph)
  expect(layout.paths).toHaveLength(3)
  expect(fieldGraph(nodes).links).toHaveLength(0)
  expect(view.fields.map((f) => f.name)).toEqual(['*'])
})

for (const dialect of ['mysql', 'postgres'] as const) {
  function annotated(sql: string) {
    const { nodes } = analyze(sql, dialect)
    const catalog: Record<string, Record<string, string>> = {
      orders: { id: '订单编号', amount: '  订单金额\n单位为元  ', note: '  ', qty: '商品数量' },
      summary: { id: '索引编号', total: '成交额' },
    }
    const enriched: DiagramNode[] = nodes.map((node) => {
      const comments = catalog[node.name]
      if (!comments) return node
      const columns = Object.entries(comments).map(([name, comment]) => ({ name, ty: 'int', comment }))
      return { ...node, metadata: { kind: 'table', columns, dependencies: [] } }
    })
    const graph = fieldGraph(enriched)
    const row = (name: string, field: string) => graph.find(nodes.find((n) => n.name === name)!.id, field)!
    return { row, graph, nodes }
  }

  test(dialect + ' 确认的字段、别名和通配符可沿用备注，聚合和条件表达式只列来源备注', () => {
    const { row, nodes } = annotated(
      'WITH s AS (SELECT id AS number_id, SUM(amount) AS gross, CASE WHEN qty > 0 THEN qty ELSE 0 END AS pieces FROM orders GROUP BY id, qty) SELECT s.* FROM s',
    )
    expect(row('查询结果', 'number_id').comment).toMatchObject({ text: '订单编号', label: 'orders.id' })
    for (const name of ['s', '查询结果']) {
      const gross = row(name, 'gross')
      expect(gross.comment).toBeUndefined()
      expect(gross.sourceComments?.map((c) => c.text)).toEqual(['订单金额\n单位为元'])
      expect(row(name, 'pieces').comment).toBeUndefined()
      expect(row(name, 'pieces').sourceComments?.map((c) => c.text)).toEqual(['商品数量'])
    }
    expect([...fieldGraph(nodes).rows.values()].flat().some((r) => r.comment || r.sourceComments)).toBe(
      false,
    )
    const { row: expanded } = annotated('SELECT * FROM orders')
    expect(expanded('查询结果', 'amount').comment?.text).toBe('订单金额\n单位为元')
    expect(expanded('查询结果', 'note').comment).toBeUndefined()
  })

  test(dialect + ' 同名输出彼此独立，表达式来源去重，UNION 与待定来源不自动命名', () => {
    const { graph, nodes } = annotated(
      'SELECT id AS x, qty AS x, qty * amount + qty AS value_total FROM orders',
    )
    const [first, second, total] = graph.rows.get(nodes.find((n) => n.kind === 'result')!.id)!
    expect(first.comment?.text).toBe('订单编号')
    expect(second.comment?.text).toBe('商品数量')
    expect(total.comment).toBeUndefined()
    expect(total.sourceComments?.map((c) => c.label).sort()).toEqual(['orders.amount', 'orders.qty'])
    const union = annotated('SELECT id FROM orders UNION ALL SELECT id FROM orders')
    expect(union.row('查询结果', 'id').comment).toBeUndefined()
    const unresolved = annotated('SELECT id FROM orders o JOIN summary s ON o.id = s.id')
    expect(unresolved.row('查询结果', 'id').comment).toBeUndefined()
    expect(unresolved.row('查询结果', 'id').sourceComments).toBeUndefined()
  })

  test(dialect + ' 写入目标优先使用自身备注，继续引用时不会跨过目标继承原始备注', () => {
    const { row } = annotated(
      'INSERT INTO summary (id,total) SELECT id, SUM(amount) FROM orders GROUP BY id; SELECT id, total FROM summary',
    )
    expect(row('summary', 'total').comment?.text).toBe('成交额')
    expect(row('summary', 'total').sourceComments?.map((c) => c.label)).toEqual(['orders.amount'])
    expect(row('查询结果', 'id').comment?.text).toBe('索引编号')
    expect(row('查询结果', 'total').comment?.text).toBe('成交额')
    expect(row('查询结果', 'total').sourceComments).toBeUndefined()
    const cycle = annotated(
      'INSERT INTO b (id) SELECT id FROM orders; INSERT INTO orders (id) SELECT id FROM b',
    )
    expect(cycle.row('b', 'id').comment?.text).toBe('订单编号')
  })
}
