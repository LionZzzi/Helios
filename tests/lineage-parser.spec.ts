import { expect, test } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'

for (const dialect of ['mysql', 'postgres'] as const) {
  test(`${dialect} 的 CTE、连接和聚合保留逐层来源`, () => {
    const { nodes, edges, warnings } = analyze(
      `WITH sales AS (SELECT customer_id, SUM(amount) AS total FROM paid_orders GROUP BY customer_id)
       SELECT c.city, SUM(s.total) AS revenue FROM sales AS s
       JOIN customers AS c ON c.id = s.customer_id GROUP BY c.city`,
      dialect,
    )
    const byName = (name: string) => nodes.find((n) => n.name === name)!
    const sales = byName('sales')
    const orders = byName('paid_orders')
    const customers = byName('customers')
    const result = byName('查询结果')
    expect(warnings).toEqual([])
    expect(nodes).toHaveLength(4)
    expect(sales.kind).toBe('cte')
    expect(sales.fields[1].sources).toEqual([{ nodeId: orders.id, column: 'amount' }])
    expect(customers.fields.map((f) => f.name).sort()).toEqual(['city', 'id'])
    expect(result.fields[1]).toMatchObject({
      name: 'revenue',
      expression: expect.stringContaining('SUM'),
      sources: [{ nodeId: sales.id, column: 'total' }],
    })
    expect(edges).toHaveLength(3)
    expect(edges).toContainEqual({ from: orders.id, to: sales.id })
    expect(edges).toContainEqual({ from: sales.id, to: result.id })
    expect(edges).toContainEqual({ from: customers.id, to: result.id })
  })

  test(`${dialect} 的子查询与 UNION 按位置映射到视图和写入目标`, () => {
    const { nodes, warnings } = analyze(
      `CREATE VIEW api.v AS SELECT q.id FROM (SELECT a AS id FROM t UNION ALL SELECT b FROM u ORDER BY id) q;
       CREATE TABLE stage AS SELECT id FROM api.v;
       INSERT INTO dest (uid) SELECT id FROM stage;`,
      dialect,
    )
    const byName = (name: string) => nodes.find((n) => n.name === name)!
    const q = byName('q')
    expect(warnings).toEqual([])
    expect(q.kind).toBe('subquery')
    expect(q.fields[0].sources).toEqual([
      { nodeId: byName('t').id, column: 'a' },
      { nodeId: byName('u').id, column: 'b' },
    ])
    expect(byName('u').fields.map((f) => f.name)).toEqual(['b'])
    expect(byName('v')).toMatchObject({
      kind: 'view',
      [dialect === 'mysql' ? 'database' : 'schema']: 'api',
    })
    expect(byName('v').fields[0].sources).toEqual([{ nodeId: q.id, column: 'id' }])
    expect(byName('stage').fields[0].sources).toEqual([{ nodeId: byName('v').id, column: 'id' }])
    expect(byName('dest').fields[0]).toMatchObject({
      name: 'uid',
      sources: [{ nodeId: byName('stage').id, column: 'id' }],
    })
    expect(nodes.some((n) => n.kind === 'result')).toBe(false)
  })

  test(`${dialect} 的 USING 明确指定了两侧的连接列`, () => {
    const { nodes, warnings } = analyze('SELECT id FROM a JOIN b USING (id)', dialect)
    const sources = nodes.filter((n) => n.kind === 'table').map((n) => ({ nodeId: n.id, column: 'id' }))
    expect(warnings).toEqual([])
    expect(sources).toHaveLength(2)
    expect(nodes.find((n) => n.kind === 'result')!.fields[0].sources).toEqual(sources)
  })

  test(`${dialect} 区分通配符、计数、字面量和有歧义的列`, () => {
    const { nodes, warnings } = analyze(
      `SELECT *, a.*, COUNT(*) AS n, 'a.fake; b.fake' AS txt, id FROM a JOIN b ON a.k=b.k WHERE b.ok=1`,
      dialect,
    )
    const a = nodes.find((n) => n.name === 'a')!
    const b = nodes.find((n) => n.name === 'b')!
    const fields = nodes.find((n) => n.kind === 'result')!.fields
    const star = { nodeId: a.id, column: '*' }
    expect(fields[0]).toMatchObject({ name: '*', sources: [star, { nodeId: b.id, column: '*' }] })
    expect(fields[1].sources).toEqual([star])
    expect(fields[2]).toMatchObject({ expression: 'COUNT(*)', sources: [] })
    expect(fields[3].sources).toEqual([])
    expect(fields[4]).toMatchObject({ unresolved: ['id'], sources: [] })
    expect(warnings.length).toBeGreaterThan(0)
    expect(b.fields.map((f) => f.name).sort()).toEqual(['*', 'k', 'ok'])
  })
}

test('MySQL 多层左嵌套 JOIN 保持别名、条件和原始 SQL 位置', () => {
  const sql = `SELECT 1;
    SELECT a.id, d.amount, 'from ((x join y) join z)' AS note
    FROM ( /* ) */ ((a JOIN b ON (b.id = a.id))
      LEFT JOIN c ON c.id = b.id)
      JOIN d ON d.id = c.id)
    WHERE d.amount > 0`
  const { nodes, edges, warnings } = analyze(sql, 'mysql')
  const output = nodes.find((n) => n.name === '查询结果 2')!
  expect(warnings).toEqual([])
  expect(edges).toHaveLength(4)
  expect(output.fields[1].sources).toEqual([
    { nodeId: nodes.find((n) => n.name === 'd')!.id, column: 'amount' },
  ])
  expect(output.fields[2].expression).toContain('from ((x join y) join z)')
  expect(output.conditions?.map(({ range }) => sql.slice(range!.from, range!.to).trim())).toEqual([
    'b.id',
    'a.id',
    'c.id',
    'b.id',
    'd.id',
    'c.id',
    'd.amount',
  ])
})

test('MySQL CAST 的 CHARSET 和 CHARACTER SET 保留字符集、引用位置和 UNION 投影', () => {
  const sql = `SELECT 1;
    SELECT CAST(name AS CHAR(1000) CHARSET utf8mb4) AS path,
      CAST(code AS CHAR CHARACTER SET latin1) AS label, 'CHARSET utf8mb4' AS note
    FROM categories WHERE id > 0
    UNION ALL SELECT name, code, CAST(note AS CHAR CHARSET utf8mb4) FROM archive WHERE active = 1`
  const { nodes, warnings } = analyze(sql, 'mysql')
  const output = nodes.find((n) => n.name === '查询结果 2')!
  expect(warnings).toEqual([])
  expect(output.fields[0].expression).toContain('CHARACTER SET utf8mb4')
  expect(output.fields[2].expression).toContain("'CHARSET utf8mb4'")
  expect(output.fields[1].ranges?.map((r) => sql.slice(r.from, r.to))).toEqual([
    'CAST(code AS CHAR CHARACTER SET latin1) AS label',
    'code',
  ])
  expect(output.conditions?.map(({ range }) => sql.slice(range!.from, range!.to).trim())).toEqual([
    'id',
    'active',
  ])
  const invalid = 'SELECT CAST(name AS CHAR CHARSET utf8mb4) FROM'
  expect(() => analyze(invalid, 'mysql')).toThrow(`第 1 行第 ${invalid.length + 1} 列`)
})

test('MySQL 的 JOIN 和 CTE 紧邻闭括号时仍保留两侧来源', () => {
  const sql = 'WITH t AS (SELECT a.id FROM (a JOIN b ON b.id=a.id)) SELECT id FROM t'
  const { nodes, warnings } = analyze(sql, 'mysql')
  expect(warnings).toEqual([])
  const cte = nodes.find((n) => n.kind === 'cte')!
  expect(cte.conditions?.map(({ range }) => sql.slice(range!.from, range!.to).trim())).toEqual([
    'b.id',
    'a.id',
  ])
})

test('保留 PostgreSQL 引号内的名称和相关子查询的作用域', () => {
  const { nodes, edges } = analyze(
    `SELECT p."ItemId" FROM "Sales"."Order.Items" p
     WHERE EXISTS (SELECT 1 FROM audit.log l WHERE l.id = p."LogId")`,
    'postgres',
  )
  const items = nodes.find((n) => n.schema === 'Sales')!
  expect(items.name).toBe('Order.Items')
  expect(items.fields.map((f) => f.name)).toEqual(['ItemId', 'LogId'])
  expect(edges).toContainEqual({ from: items.id, to: nodes.find((n) => n.kind === 'subquery')!.id })
})

test('脚本可跳过不支持的语句，语法错误给出中文提示', () => {
  const { warnings, nodes } = analyze('DROP TABLE t; SELECT `Price` FROM `shop`.`items`;', 'mysql')
  expect(warnings.join()).toContain('DROP')
  expect(nodes.find((n) => n.database === 'shop')!.fields[0].name).toBe('Price')
  expect(() => analyze('SELECT * FROM', 'postgres')).toThrow(/解析失败/)
})

test('命名窗口只影响实际引用它的表达式，重复引用不重复连线，保留 SQL 位置', () => {
  const sql =
    "SELECT 1; SELECT `w`, 'OVER `w`' AS note, lag(sum(x)) OVER `w` AS prev, " +
    'sum(x) OVER `按 地区` AS regional, lag(x) OVER `w` + lead(x) OVER `w` AS both_sides ' +
    'FROM t WINDOW `w` AS (ORDER BY event_time), `按 地区` AS (PARTITION BY area)'
  const result = analyze(sql, 'mysql')
  expect(result.warnings).toEqual([])
  const out = result.nodes.find((n) => n.name === '查询结果 2')!
  expect(out.fields[0].sources[0].column).toBe('w')
  expect(out.fields[1].expression).toBe("'OVER `w`'")
  expect(out.fields[2].expression).toContain('OVER `w`')
  expect(out.fields[3].expression).toContain('OVER `按 地区`')
  expect(out.fields.map((f) => f.conditions?.map((c) => c.column) ?? [])).toEqual([
    [],
    [],
    ['event_time'],
    ['area'],
    ['event_time'],
  ])
  const at = out.fields[3].conditions![0].range!
  expect(sql.slice(at.from, at.to).trim()).toBe('area')
})
