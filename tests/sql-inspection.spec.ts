import { test, expect, type Page } from '@playwright/test'
import { inspectSql, ddlField } from '../src/sql/inspection'
import type { Target } from '../src/sql/metadata'
import type { Catalog, Kind, Request } from '../src/types'
import { connectTestSession } from './session'

const rows: Catalog = [
  ['orders', 'id', 'bigint', null, '客户订单', 'public'],
  ['orders', 'customer_id', 'bigint', '客户编号', null],
  ['orders', 'amount', 'numeric(10,2)', '含税金额', null],
  ['customers', 'id', 'bigint', null, '客户'],
  ['customers', 'full_name', 'text', '姓名', null],
]
const catalog: Target = {
  schema: 'public',
  namespaces: ['public', 'sales'],
  catalog: async (schema) => (schema === 'sales' ? [['orders', 'code', 'text', null, '历史订单']] : rows),
}
const problems = async (sql: string, kind: Kind = 'postgres', target: Target = catalog) =>
  (await inspectSql(sql, kind, target)).filter((i) => i.issue).map((i) => sql.slice(i.from, i.to))

for (const kind of ['mysql', 'postgres'] as const) {
  test(kind + ' 字段拼写、别名、重名列和未知表独立诊断，跨语句隔离', async () => {
    const sql =
      'SELECT id, c.full_name, x.amount, o.amout FROM orders o JOIN customers c ON o.customer_id=c.id; SELECT id FROM ordres'
    const items = (await inspectSql(sql, kind, catalog)).filter((i) => i.issue)
    expect(items.map((i) => sql.slice(i.from, i.to))).toEqual(['id', 'x', 'amout', 'ordres'])
    expect(items[0].fixes).toEqual(['o.id', 'c.id'])
    expect(items[2].fixes).toEqual(['amount'])
    expect(items[3].fixes).toEqual(['orders'])
  })
  test(kind + ' CTE、派生表、关联子查询和 UNION 各分支单独解析', async () => {
    const sql =
      'WITH src AS (SELECT customer_id AS cid, amount FROM orders) SELECT s.cid, d.full_name FROM src s JOIN (SELECT id, full_name FROM customers) d ON s.cid=d.id WHERE EXISTS (SELECT 1 FROM orders o WHERE o.id=s.cid) UNION ALL SELECT id, missing FROM customers'
    expect(await problems(sql, kind)).toEqual(['missing'])
    const links = await inspectSql(sql, kind, catalog)
    expect(links.find((i) => i.from === sql.indexOf('s.cid') + 2)?.definition).toMatchObject({
      from: sql.indexOf('cid'),
    })
    expect(links.find((i) => i.from === sql.indexOf('FROM src') + 5)?.definition).toMatchObject({
      from: sql.indexOf('src'),
    })
    expect(links.find((i) => i.from === sql.indexOf('d.full_name') + 2)?.definition).toMatchObject({
      from: sql.indexOf('id, full_name') + 4,
    })
  })
  test(kind + ' 本页建表和增加字段可离线定位，字符串、注释与参数不作为引用', async () => {
    const sql =
      "CREATE TEMPORARY TABLE scratch (uid bigint); ALTER TABLE scratch ADD COLUMN code text; SELECT s.code, :name, 'm.nope' FROM scratch s /* o.bad */ WHERE uid = 1"
    const hints = await inspectSql(sql, kind)
    expect(hints.filter((i) => i.issue)).toEqual([])
    expect(hints.find((i) => i.from === sql.indexOf('s.code') + 2)?.definition).toMatchObject({
      from: sql.indexOf('code text'),
    })
    expect(hints.find((i) => i.from === sql.lastIndexOf('scratch'))?.definition).toMatchObject({
      from: sql.indexOf('scratch'),
    })
  })
}

test('只读可见目录，未知模式、加载失败和截断时不对缺少的名称下结论', async () => {
  const lookups: string[] = []
  const broken: Target = {
    ...catalog,
    catalog: async (name) => {
      lookups.push(name)
      if (name === 'sales') throw Error('不可访问')
      return Array(50_000).fill(rows[0])
    },
  }
  expect(
    await problems(
      'SELECT o.a FROM orders o; SELECT x.a FROM sales.ext x; SELECT id FROM hidden.xyz; SELECT * FROM other',
      'postgres',
      broken,
    ),
  ).toEqual([])
  expect(lookups.sort()).toEqual(['public', 'sales'])
})

test('区分 PostgreSQL 引号、参数、类型转换和美元引号，字段定位只匹配定义', async () => {
  const sql =
    'SELECT a."金额", a."Amount", $1::numeric, $$a.unknown$$ FROM sales."Order Items" AS a WHERE a."Amount" > :min'
  const target: Target = {
    ...catalog,
    catalog: async () => [['Order Items', 'Amount', 'numeric', null, null]],
  }
  expect(await problems(sql, 'postgres', target)).toEqual(['"金额"'])
  const ddl =
    '-- id\nCREATE TABLE sales."Order Items" ("id" bigint, "Amount" numeric(10,2), PRIMARY KEY ("id"))'
  expect(ddlField(ddl, 'postgres', 'id')?.from).toBe(ddl.indexOf('"id"'))
  expect(ddlField(ddl, 'postgres', 'Amount')?.from).toBe(ddl.indexOf('"Amount"'))
  expect(ddlField('CREATE VIEW orders AS SELECT id FROM t', 'postgres', 'id')).toBeUndefined()
})

test('识别常见语法问题，正确处理锁定子句、聚合、别名和转义', async () => {
  expect(await problems("SELEC 1; SELECT id, FROM orders; SELECT * FROM; SELECT (1; SELECT 'abc")).toEqual([
    'SELEC',
    ',',
    'FROM',
    '(',
    "'",
  ])
  expect(
    await problems(
      "SELECT amount FROM orders WHERE id=:id FOR UPDATE; SELECT sum(amount) AS total FROM orders GROUP BY customer_id ORDER BY total DESC; SELECT $$ ' $$, 1 /* ok */",
    ),
  ).toEqual([])
  expect(
    await problems(
      'INSERT INTO orders (id, amout) VALUES (:id, 33); UPDATE orders SET amount = 0 WHERE customer_id = 42',
    ),
  ).toEqual(['amout'])
})

async function setup(page: Page, kind: Kind = 'postgres', override?: (r: Request) => unknown) {
  const calls: { r: Request; db: string }[] = []
  await connectTestSession(
    page,
    (r, db) => {
      calls.push({ r, db })
      const result = override?.(r)
      if (result !== undefined) return result
      if (r.action === 'schemas') return [['public'], ['sales']]
      if (r.action === 'catalog') return catalog.catalog(r.schema)
      if (r.action === 'ddl')
        return 'CREATE TABLE orders (id bigint, customer_id bigint, amount numeric(10,2))'
      return []
    },
    kind,
    ['main', 'sales'],
  )
  await page.getByRole('banner').getByText('新建查询').click()
  const cm = page.getByLabel('SQL 编辑器', { exact: true })
  await cm.click()
  return { cm, calls, hint: page.locator('.sql-hint') }
}

test('输入后显示问题，鼠标悬停可修正、撤销，F2 定位问题，不执行 SQL', async ({ page }) => {
  const { cm, calls, hint } = await setup(page)
  await page.keyboard.insertText('SELECT o.amout FROM orders o')
  const warning = cm.locator('.cm-sql-warning')
  await expect(warning).toHaveText('amout')
  await warning.hover()
  await expect(hint).toContainText('未找到字段')
  await hint.getByRole('button', { name: '改为 amount' }).click()
  await expect(cm).toHaveText('SELECT o.amount FROM orders o')
  await expect(cm.locator('.cm-sql-ref').filter({ hasText: 'amount' })).toBeVisible()
  await expect(warning).toHaveCount(0)
  await page.keyboard.press('Meta+z')
  await expect(warning).toBeVisible()
  await page.keyboard.press('F2')
  await expect(hint).toContainText('未找到字段')
  await page.keyboard.press('Escape')
  await expect(hint).toHaveCount(0)
  expect(calls.filter(({ r }) => r.action === 'query')).toHaveLength(0)
  expect(calls.filter(({ r }) => r.action === 'catalog')).toHaveLength(1)
  expect(await page.pageErrors()).toEqual([])
})

test('字段提示显示类型备注，悬停按钮定位 DDL 字段，跨模式跳转沿用真实目标', async ({ page }) => {
  const { cm, calls, hint } = await setup(page)
  const sql = 'SELECT o.amount, h.code FROM orders o JOIN sales.orders h ON o.id = h.code'
  await page.keyboard.insertText(sql)
  await cm.locator('.cm-sql-ref').filter({ hasText: 'amount' }).hover()
  await expect(hint).toContainText('public.orders.amount')
  await expect(hint).toContainText('numeric(10,2)')
  await expect(hint).toContainText('含税金额')
  await hint.getByRole('button', { name: '跳转定义' }).click()
  await expect(page.locator('.ddl-field')).toHaveText('amount')
  await cm
    .locator('.cm-sql-ref')
    .filter({ hasText: 'code' })
    .first()
    .click({ modifiers: ['Meta'] })
  await expect(page.getByLabel('查看 DDL')).toContainText('sales')
  expect(
    calls
      .filter(({ r }) => r.action === 'ddl')
      .map(({ r, db }) => r.action === 'ddl' && [db, r.table.schema, r.table.name]),
  ).toEqual([
    ['main', 'public', 'orders'],
    ['main', 'sales', 'orders'],
  ])
  await expect(cm).toHaveText(sql)
  expect(await page.pageErrors()).toEqual([])
})

test('离线 F12 选中脚本内声明，依据原文 UTF-16 偏移量定位', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('banner').getByText('新建查询').click()
  const cm = page.getByLabel('SQL 编辑器', { exact: true })
  await cm.click()
  await page.keyboard.insertText('-- 🛒\nCREATE TABLE cart (product_id int);\nSELECT product_id FROM cart')
  await cm.locator('.cm-sql-ref').filter({ hasText: 'product_id' }).click()
  await page.keyboard.press('F12')
  await page.keyboard.insertText('item_id')
  await expect(cm).toContainText('CREATE TABLE cart (item_id int)')
  await expect(cm).toContainText('SELECT product_id FROM cart')
  expect(await page.pageErrors()).toEqual([])
})

test('切换模式后忽略旧请求，打开定义只使用新的目录', async ({ page }) => {
  let release!: (v: Catalog) => void
  const old = new Promise<Catalog>((resolve) => {
    release = resolve
  })
  const { cm, calls, hint } = await setup(page, 'postgres', (r) =>
    r.action === 'catalog' && !r.schema ? old : undefined,
  )
  await page.keyboard.insertText('SELECT code FROM orders')
  await expect.poll(() => calls.filter(({ r }) => r.action === 'catalog').length).toBe(1)
  await page.getByLabel('选择模式').selectOption('sales')
  const code = cm.locator('.cm-sql-ref').filter({ hasText: 'code' })
  await expect(code).toBeVisible()
  release(rows)
  await code.hover()
  await expect(hint).toContainText('sales.orders.code')
  await expect(cm.locator('.cm-sql-warning')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})

test('表函数、锁定、时间和布尔字面量、冲突更新不会误报成字段或表名', async () => {
  const sql = [
    'SELECT x.id FROM generate_series(1, 5) AS x(id)',
    "SELECT x.value FROM json_each('{}') AS x",
    'SELECT amount IS NOT DISTINCT FROM id FROM orders WHERE amount IS NOT NULL FOR UPDATE SKIP LOCKED',
    "SELECT CURRENT_DATE + interval '1 day', TRUE, false, null, amount FROM orders",
    'INSERT INTO orders (id,amount) VALUES (1,2) ON CONFLICT (id) DO UPDATE SET amount=excluded.amount RETURNING id',
  ]
  expect(await problems(sql.join(';'))).toEqual([])
  expect(await problems('SELECT id FRM orders; SELECT * FROM orders WHRE id = 1')).toEqual(['FRM', 'WHRE'])
})

test('MySQL 跨库表通过 Ctrl 点击定位，其他查询页与重跑不改变目标', async ({ page }) => {
  const { cm, calls } = await setup(page, 'mysql')
  await page.keyboard.insertText('SELECT a.code FROM sales.orders a;')
  await cm
    .locator('.cm-sql-ref')
    .filter({ hasText: 'orders' })
    .click({ modifiers: ['Control'] })
  await expect(page.getByLabel('查看 DDL')).toContainText('sales')
  expect(calls.filter(({ r }) => r.action === 'ddl')).toEqual([
    { db: 'sales', r: { action: 'ddl', table: { name: 'orders', schema: 'sales' } } },
  ])
  await expect(page.getByLabel('选择数据库')).toHaveValue('main')
  expect(calls.some(({ r }) => r.action === 'query')).toBe(false)
})

test('关闭自动检查和悬停后，F12 按需获取定义，不要求开启自动补全', async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ['sqlDiagnostics', 'sqlHover', 'autocomplete'])
      localStorage.setItem('helios.' + name, 'false')
  })
  const { cm, calls, hint } = await setup(page)
  await page.keyboard.insertText('SELECT bad_name FROM orders')
  await page.keyboard.press('F12')
  await expect(page.getByLabel('查看 DDL')).toContainText('orders')
  await expect(cm.locator('.cm-sql-warning')).toHaveCount(0)
  await expect(hint).toHaveCount(0)
  expect(calls.filter(({ r }) => r.action === 'catalog')).toHaveLength(1)
})

test('脚本开头的错误、未闭合引号和注释定位到原文，跳转按钮按顺序循环', async ({ page }) => {
  const { cm, hint } = await setup(page)
  await page.keyboard.insertText('SELEC 1; SELECT (2; /* unfinished')
  await expect(cm.locator('.cm-sql-error')).toHaveText(['SELEC', '(', '/*'])
  await page.getByTitle('定位下一个 SQL 问题 (F2)').click()
  await expect(hint).toContainText('语句开头')
  await page.keyboard.press('F2')
  await expect(hint).toContainText('左括号')
  await page.keyboard.press('Shift+F2')
  await expect(hint).toContainText('语句开头')
  expect(await page.pageErrors()).toEqual([])
})

test('目录读取未结束时先标出语法问题，编辑后旧请求不覆盖新提示', async ({ page }) => {
  let release!: (v: Catalog) => void
  const waiting = new Promise<Catalog>((resolve) => {
    release = resolve
  })
  const { cm, calls } = await setup(page, 'postgres', (r) => (r.action === 'catalog' ? waiting : undefined))
  await page.keyboard.insertText('SELECT amout, FROM orders;')
  await expect(cm.locator('.cm-sql-error')).toHaveText(',')
  await expect.poll(() => calls.some(({ r }) => r.action === 'catalog')).toBe(true)
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT amount FROM orders;')
  release(rows)
  await expect(cm.locator('.cm-sql-ref').filter({ hasText: 'amount' })).toBeVisible()
  await expect(page.locator('.sql-issues')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})

test('超过 128,000 字符只处理当前语句，F2 与修正保持正确的文档位置', async ({ page }) => {
  const { cm, hint } = await setup(page)
  await page.keyboard.insertText("SELECT 'more'; -- " + 'a'.repeat(129000) + '\nSELECT amout FROM orders;')
  await expect(cm.locator('.cm-sql-warning')).toHaveText('amout')
  await page.keyboard.press('F2')
  await hint.getByRole('button', { name: '改为 amount' }).click()
  await expect(cm).toContainText('SELECT amount FROM orders;')
  await expect(cm.locator('.cm-sql-warning')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})

test('同名表按完整模式定位，省略模式时提示歧义，补全运算符检查', async () => {
  const sql =
    'SELECT public.orders.id, sales.orders.code, orders.id FROM public.orders JOIN sales.orders ON public.orders.id = sales.orders.code'
  const items = await inspectSql(sql, 'postgres', catalog)
  expect(items.find((i) => i.from === sql.indexOf('.id') + 1)?.definition).toEqual({
    table: { schema: 'public', name: 'orders' },
    column: 'id',
  })
  expect(items.find((i) => i.from === sql.indexOf('.code') + 1)?.definition).toEqual({
    table: { schema: 'sales', name: 'orders' },
    column: 'code',
  })
  expect(items.filter((i) => i.issue).map((i) => i.title)).toEqual(['表名「orders」有多个来源'])
  expect(await problems('SELECT * FROM orders WHERE amount >')).toEqual(['>'])
})
