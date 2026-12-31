import { test, expect } from '@playwright/test'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import type { Catalog, Kind } from '../src/types'
import { sqlCompletion } from '../src/sql/completion'
import type { Target } from '../src/sql/metadata'

const rows: Catalog = [
  ['orders', 'id', 'int', null, '订单'],
  ['orders', 'customer_id', 'int', '客户编号', null],
  ['orders', 'order_no', 'text', '订单号', null],
  ['customers', 'id', 'int', null, '客户'],
  ['customers', 'full_name', 'text', '姓名', null],
]

function fixture(): Target {
  return {
    schema: 'main',
    namespaces: ['main', 'sales'],
    catalog: async (schema) => (schema === 'main' ? rows : [['orders', 'sales_id', 'int', null, null]]),
  }
}

async function suggest(
  input: string,
  kind: Kind = 'mysql',
  target: Target | null = fixture(),
  explicit = false,
) {
  const pos = input.indexOf('|')
  const state = EditorState.create({
    doc: input.replace('|', ''),
    extensions: [sql({ dialect: kind === 'mysql' ? MySQL : PostgreSQL })],
  })
  const result = await sqlCompletion(
    kind,
    () => target ?? undefined,
  )(new CompletionContext(state, pos, explicit))
  const options = result?.options ?? []
  return {
    options,
    labels: options.map((o) => o.label),
    insert(i = 0) {
      const option = options[i]
      const text = option.apply ?? option.label
      if (typeof text !== 'string') throw Error('Expected text completion')
      return state.sliceDoc(0, result!.from) + text + state.sliceDoc(result!.to ?? pos)
    },
  }
}

for (const kind of ['mysql', 'postgres'] as const) {
  test(kind + ' 当前语句单独补全，联表字段使用别名且按列名前缀匹配', async () => {
    const single = await suggest('SELECT * FROM customers; SELECT cust| FROM orders o', kind)
    expect(single.labels[0]).toBe('customer_id')
    const from = ' FROM orders AS o JOIN customers c ON o.customer_id=c.id'
    const multi = await suggest('SELECT cust|' + from, kind)
    expect(multi.insert()).toBe('SELECT o.customer_id' + from)
    expect(multi.options[0].detail).toContain('客户编号')
    expect((await suggest('SELECT id|' + from, kind)).labels.slice(0, 2).sort()).toEqual(['c.id', 'o.id'])
    expect((await suggest('SELECT c.|' + from, kind)).labels.sort()).toEqual(['full_name', 'id'])
  })
}

test('CTE 和派生表按输出字段、别名和通配符补全，隔离子查询', async () => {
  const withSql =
    'WITH a AS (SELECT order_no AS num, customer_id FROM orders), b AS (SELECT a.*, 1 AS extra FROM a) '
  expect((await suggest(withSql + 'SELECT b.| FROM b')).labels.sort()).toEqual([
    'customer_id',
    'extra',
    'num',
  ])
  expect((await suggest(withSql + 'SELECT * FROM b|')).labels[0]).toBe('b')
  expect(
    (
      await suggest('SELECT d.| FROM (SELECT order_no num, count(*) AS total FROM orders) AS d')
    ).labels.sort(),
  ).toEqual(['num', 'total'])
  expect(
    (
      await suggest('WITH t(code, label) AS (SELECT id, full_name FROM customers) SELECT t.| FROM t')
    ).labels.sort(),
  ).toEqual(['code', 'label'])
  expect(
    (await suggest('SELECT o.| FROM orders o WHERE EXISTS (SELECT 1 FROM customers o)')).labels,
  ).toContain('order_no')
  expect(
    (await suggest('SELECT * FROM orders o WHERE EXISTS (SELECT o.| FROM customers o)')).labels.sort(),
  ).toEqual(['full_name', 'id'])
  expect(
    (await suggest('SELECT * FROM orders o WHERE EXISTS (SELECT o.| FROM customers c)')).labels,
  ).toContain('order_no')
  expect(
    (await suggest('SELECT full| FROM orders UNION ALL SELECT full_name FROM customers')).labels,
  ).not.toContain('full_name')
  expect((await suggest('SELECT order_no AS num FROM orders ORDER BY n|')).labels[0]).toBe('num')
})

test('ON 优先列出双向复合外键，缺少关系时才根据兼容的列名推测', async () => {
  const example = 'SELECT * FROM orders o JOIN customers c ON |'
  const inferred = await suggest(example)
  expect(inferred.labels[0]).toBe('o.customer_id = c.id')
  expect(inferred.options[0].detail).toContain('推测')
  const data: Target = {
    ...fixture(),
    joinKeys: async () => [
      ['main', 'orders', 'fk_trade', 'order_no', 'main', 'customers', 'full_name'],
      ['main', 'orders', 'fk_trade', 'customer_id', 'main', 'customers', 'id'],
    ],
  }
  const result = await suggest(example, 'mysql', data)
  expect(result.labels[0]).toBe('o.order_no = c.full_name AND o.customer_id = c.id')
  expect(result.options[0].detail).toContain('外键')
  expect(result.labels).not.toContain('o.customer_id = c.id')
  const reverse = await suggest('SELECT * FROM customers c JOIN orders o ON |', 'postgres', data)
  expect(reverse.labels[0]).toBe('o.order_no = c.full_name AND o.customer_id = c.id')
  const fallback = await suggest(example, 'mysql', {
    ...data,
    joinKeys: async () => {
      throw Error('无权限')
    },
  })
  expect(fallback.labels[0]).toBe('o.customer_id = c.id')
})

test('本页 DDL 无需执行，离线也能补全，不修改目录缓存', async () => {
  const ddl =
    'CREATE TEMPORARY TABLE IF NOT EXISTS tmp (a int, b decimal(10,2), PRIMARY KEY(a), CONSTRAINT chk CHECK (a>0)); ALTER TABLE tmp ADD COLUMN IF NOT EXISTS tag text; '
  expect((await suggest(ddl + 'SELECT t.| FROM tmp t', 'mysql', null)).labels.sort()).toEqual([
    'a',
    'b',
    'tag',
  ])
  expect((await suggest(ddl + 'SELECT * FROM tm|', 'mysql', null)).labels[0]).toBe('tmp')
  const pg = 'CREATE TABLE sales."Case" ("Order No" integer, "x""y" text); SELECT t.| FROM sales."Case" t'
  const offline = await suggest(pg, 'postgres', {
    ...fixture(),
    catalog: async () => {
      throw Error('离线')
    },
  })
  expect(offline.labels.sort()).toEqual(['Order No', 'x"y'])
  expect(offline.insert(offline.options.findIndex((opt) => opt.label === 'x"y'))).toContain('t."x""y"')
  const sql =
    'CREATE TABLE snapshot AS SELECT order_no AS num, customer_id FROM orders; SELECT t.| FROM snapshot t'
  expect((await suggest(sql)).labels.sort()).toEqual(['customer_id', 'num'])
  expect((await suggest('ALTER TABLE orders ADD extra int; SELECT o.| FROM orders o')).labels).toContain(
    'extra',
  )
  expect((await suggest('SELECT o.| FROM orders o')).labels).not.toContain('extra')
  expect((await suggest('SELECT t.| FROM tmp t')).labels).toEqual([])
})

test('补全按方言和位置推荐函数、关键字、插入列和更新列', async () => {
  expect((await suggest('sel|')).labels[0]).toBe('SELECT')
  expect((await suggest('SELECT date_tr|', 'postgres')).options[0]).toMatchObject({
    label: 'DATE_TRUNC',
    type: 'function',
  })
  expect((await suggest('SELECT ifnu|', 'mysql')).options[0]).toMatchObject({
    label: 'IFNULL',
    type: 'function',
  })
  expect((await suggest('SELECT ifnu|', 'postgres')).labels).not.toContain('IFNULL')
  expect((await suggest('SELECT * FROM orders WHERE |')).labels.sort()).toEqual([
    'customer_id',
    'id',
    'order_no',
  ])
  expect((await suggest('INSERT INTO orders (|)')).labels.sort()).toEqual(['customer_id', 'id', 'order_no'])
  expect((await suggest('INSERT INTO orders (id, |)')).labels.sort()).toEqual(['customer_id', 'order_no'])
  expect((await suggest('UPDATE orders SET |')).labels.sort()).toEqual(['customer_id', 'id', 'order_no'])
  expect((await suggest('SELECT * FROM orders o wh|')).labels[0]).toBe('WHERE')
  expect((await suggest('SELECT * FROM orders o LEFT |')).labels[0]).toBe('JOIN')
  expect((await suggest('SELECT * FROM orders o GROUP |')).labels[0]).toBe('BY')
  expect((await suggest('SELECT * FROM orders o WHERE 客户|')).labels[0]).toBe('customer_id')
  expect((await suggest('SELECT * FROM 订单|')).labels[0]).toBe('orders')
})

test('不在注释和字符串内弹窗，注释、字符串和美元引用不改变当前作用域', async () => {
  for (const input of [
    "SELECT 'ord|'",
    '/* SELECT * FROM |',
    'SELECT -- cust|',
    'SELECT $body$ SELECT | ; $body$',
    '/* /* inner */ FROM | */',
  ]) {
    expect((await suggest(input, 'postgres', fixture(), true)).labels, input).toEqual([])
  }
  expect((await suggest('SELECT # FROM |', 'mysql', fixture(), true)).labels).toEqual([])
  const sql = "SELECT '; FROM customers' /* JOIN other */ , o.| FROM orders o; SELECT 1 FROM customers o"
  expect((await suggest(sql, 'postgres')).labels.sort()).toEqual(['customer_id', 'id', 'order_no'])
})

test('只按当前语句的限定名跨库，模式和别名重名时取别名，保留方言引号', async () => {
  for (const kind of ['mysql', 'postgres'] as const) {
    expect((await suggest('SELECT o.| FROM sales.orders o', kind)).labels).toEqual(['sales_id'])
    expect((await suggest('SELECT sales.orders.| FROM orders', kind)).labels).toEqual(['sales_id'])
    expect((await suggest('SELECT sales.| FROM orders AS sales', kind)).labels).toContain('order_no')
    expect((await suggest('SELECT * FROM sales.|', kind)).labels).toEqual(['orders'])
    expect((await suggest('SELECT * FROM hidden.|', kind)).labels).toEqual([])
  }
  const target: Target = {
    ...fixture(),
    catalog: async () => [['Order Items', 'Some ID', 'int', null, null]],
  }
  expect((await suggest('SELECT * FROM "Ord|er"', 'postgres', target)).insert()).toBe(
    'SELECT * FROM "Order Items"',
  )
  expect((await suggest('SELECT a.Som| FROM "Order Items" a', 'postgres', target)).insert()).toBe(
    'SELECT a."Some ID" FROM "Order Items" a',
  )
  expect((await suggest('SELECT a.Som| FROM \x60Order Items\x60 a', 'mysql', target)).insert()).toBe(
    'SELECT a.\x60Some ID\x60 FROM \x60Order Items\x60 a',
  )
})

test('表名后的半截关键字不当作别名，INSERT SELECT 的目标表不混入来源', async () => {
  expect((await suggest('SELECT * FROM orders wh|')).labels[0]).toBe('WHERE')
  expect((await suggest('SELECT * FROM orders jo|')).labels[0]).toBe('JOIN')
  expect((await suggest('INSERT INTO customers (id) SELECT cust| FROM orders o')).labels[0]).toBe(
    'customer_id',
  )
  expect((await suggest('INSERT INTO customers (id) SELECT ful| FROM orders o')).labels).not.toContain(
    'customers.full_name',
  )
  expect((await suggest('INSERT INTO customers (|) SELECT order_no FROM orders')).labels.sort()).toEqual([
    'full_name',
    'id',
  ])
})

test('大脚本仍使用光标所在语句，不把远处 DDL 合入当前目录', async () => {
  const gap = '/*' + 'x'.repeat(280000) + '*/\n'
  const input = 'CREATE TABLE orders (unexecuted text);\n' + gap + 'SELECT o.| FROM orders o'
  expect((await suggest(input)).labels.sort()).toEqual(['customer_id', 'id', 'order_no'])
  const result = await suggest(gap + 'SELECT * FROM ord|')
  expect(result.insert().slice(-20)).toBe('SELECT * FROM orders')
  expect((await suggest('SELECT * FROM ord|;' + gap)).labels[0]).toBe('orders')
})

test('关联子查询的 ON 只关联本层表，UPDATE SET 左侧不带 PG 表前缀', async () => {
  const sql = 'SELECT * FROM orders outer_o WHERE EXISTS (SELECT 1 FROM orders o JOIN customers c ON |)'
  expect((await suggest(sql, 'postgres')).labels[0]).toBe('o.customer_id = c.id')
  const update = 'UPDATE orders AS o SET cust| FROM customers c WHERE c.id=o.customer_id'
  expect((await suggest(update, 'postgres')).labels[0]).toBe('customer_id')
  expect((await suggest('SELECT s.| FROM orders o, sales.orders s', 'postgres')).labels).toEqual([
    'sales_id',
  ])
})

test('前缀命中目录末尾的表，补全不会覆盖同一脚本中的其他语句', async () => {
  const many: Catalog = Array.from({ length: 1200 }, (_, i) => ['items_' + i, 'id', 'int', null, null])
  const target: Target = { ...fixture(), catalog: async () => many }
  const selection = await suggest('SELECT * FROM items_119|; SELECT 42', 'mysql', target)
  expect(selection.labels).toContain('items_1199')
  expect(selection.insert(selection.labels.indexOf('items_1199'))).toBe(
    'SELECT * FROM items_1199; SELECT 42',
  )
})

test('JOIN 表别名后的空格可补整段 ON，不重复已有条件，不为 CROSS JOIN 推断', async () => {
  const joins = 'SELECT * FROM orders o JOIN customers c'
  const suggestion = await suggest(joins + ' |')
  expect(suggestion.labels[0]).toBe('ON o.customer_id = c.id')
  expect(suggestion.insert()).toBe(joins + ' ON o.customer_id = c.id')
  expect((await suggest(joins + ' | ON c.id=o.customer_id')).labels).not.toContain(
    'ON o.customer_id = c.id',
  )
  expect((await suggest('SELECT * FROM orders o CROSS JOIN customers c |')).labels).toEqual([])
})

test('大小写不同的物理表保留各自的列，PG 只折叠未加引号的名字', async () => {
  const catalog: Catalog = [
    ['Orders', 'legacy_id', 'int', null, null],
    ['orders', 'order_no', 'int', null, null],
  ]
  const target = { ...fixture(), catalog: async () => catalog }
  expect((await suggest('SELECT o.| FROM Orders o', 'mysql', target)).labels).toEqual(['legacy_id'])
  expect((await suggest('SELECT o.| FROM orders o', 'mysql', target)).labels).toEqual(['order_no'])
  expect((await suggest('SELECT o.| FROM "Orders" o', 'postgres', target)).labels).toEqual(['legacy_id'])
  expect((await suggest('SELECT o.| FROM Orders o', 'postgres', target)).labels).toEqual(['order_no'])
})
