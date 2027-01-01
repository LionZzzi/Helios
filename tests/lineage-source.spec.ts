import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const columns = (...names: string[]) => names.map((name) => ({ name, ty: 'numeric' }))
const view = 'SELECT region, SUM(amount) AS revenue FROM sales.orders GROUP BY region'
const ddl = 'CREATE TABLE "sales"."orders" (\n "region" text,\n "amount" numeric(10,2)\n);'

async function prepare(page: Page, read: () => Promise<string> = async () => ddl) {
  let scans = 0,
    reads = 0
  await connectTestSession(
    page,
    async (r) => {
      if (r.action === 'schemas') return [['sales'], ['reports']]
      if (r.action === 'objects') {
        if (r.group === 'views' && r.schema === 'reports') {
          scans++
          return [['daily', 'VIEW']]
        }
        return []
      }
      if (r.action === 'browse') return []
      if (r.action === 'viewDefinition') return view
      if (r.action === 'lineageMetadata')
        return r.table.name === 'orders'
          ? { kind: 'table', columns: columns('region', 'amount'), dependencies: [] }
          : {
              kind: 'view',
              columns: columns('region', 'revenue'),
              dependencies: [{ schema: 'sales', name: 'orders' }],
            }
      if (r.action === 'ddl') {
        reads++
        expect(r.table).toEqual({ schema: 'sales', name: 'orders' })
        return read()
      }
      throw Error(r.action)
    },
    'postgres',
  )
  await button(page, '血缘分析').click()
  await page.getByLabel('血缘 SQL').click()
  await page.keyboard.insertText('SELECT keep_me FROM my_draft')
  await button(page, '静态分析').click()
  await expect(button(page, 'my_draft')).toBeVisible()
  await button(page, '扫描').click()
  await button(page, '全库血缘扫描').click()
  await expect(button(page, 'reports.daily')).toBeVisible()
  return () => ({ scans, reads })
}

test.afterEach(async ({ page }) => expect((await page.pageErrors()).map((e) => e.message)).toEqual([]))

test('同一工作区从视图追到表 DDL、反查引用、编辑定义副本并恢复原稿', async ({ page }) => {
  const counts = await prepare(page)
  const definition = page.getByLabel('对象 SQL 定义')
  const mark = definition.locator('.lineage-mark')
  await expect(definition).toHaveAttribute('contenteditable', 'false')
  await expect(definition).toContainText('CREATE VIEW "reports"."daily" AS')
  await button(page, '字段血缘').click()
  await button(page, '字段 reports.daily.revenue').click()
  await expect(mark).toContainText('SUM(amount) AS revenue')
  await definition.getByText('orders', { exact: true }).click()
  await expect(button(page, 'sales.orders')).toHaveAttribute('aria-pressed', 'true')
  await expect(definition).toContainText('CREATE TABLE')
  await button(page, '字段 sales.orders.amount').click()
  await expect(mark).toHaveText('"amount"')
  const related = page.getByLabel('对象定义与关联 SQL')
  await related.selectOption({ label: '下游引用 · reports.daily' })
  await expect(mark).toHaveText('amount')
  await expect(button(page, '字段 sales.orders.amount')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '编辑并分析').click()
  const source = page.getByLabel('SQL 来源')
  const editor = page.getByLabel('血缘 SQL')
  await expect(editor).toContainText('CREATE VIEW')
  await expect(button(page, 'reports.daily')).toBeVisible()
  await editor.press('Meta+End')
  await page.keyboard.insertText(' /*副本*/')
  await source.selectOption('draft:1')
  await expect(editor).toHaveText('SELECT keep_me FROM my_draft')
  await expect(button(page, 'my_draft')).toBeVisible()
  await button(page, '新建 SQL 草稿').click()
  await expect(editor.locator('.cm-placeholder')).toBeVisible()
  await source.selectOption('draft:2')
  await expect(editor).toContainText('副本')
  await source.selectOption({ label: 'reports.daily' })
  await expect(definition).toContainText(view)
  await expect(definition).not.toContainText('副本')
  expect(counts()).toEqual({ scans: 1, reads: 1 })
})

test('迟到的建表 DDL 不会覆盖后来选择的视图，点击连线和源码可双向定位', async ({ page }) => {
  let release!: (s: string) => void
  const pending = new Promise<string>((resolve) => (release = resolve))
  const counts = await prepare(page, () => pending)
  const definition = page.getByLabel('对象 SQL 定义')
  await button(page, 'sales.orders').click()
  await expect.poll(() => counts().reads).toBe(1)
  await page.locator('.wire-hit').first().dispatchEvent('click')
  await expect(definition.locator('.lineage-mark')).toHaveText('orders')
  release(ddl)
  await button(page, '字段血缘').click()
  await page.locator('.wire-hit').last().dispatchEvent('click')
  await expect(definition.locator('.lineage-mark')).toContainText('SUM(amount)')
  await definition.getByText('amount', { exact: true }).click()
  await expect(button(page, '字段 sales.orders.amount')).toHaveAttribute('aria-pressed', 'true')
  await expect(definition).toContainText('CREATE TABLE')
  await button(page, '扫描').click()
  await button(page, '清除扫描结果').click()
  await expect(page.getByLabel('血缘 SQL')).toHaveText('SELECT keep_me FROM my_draft')
  await expect(page.getByLabel('SQL 来源').locator('option')).toHaveCount(1)
})

test('搜索切换草稿和扫描图谱，表定义权限不足仍可查看关联 SQL', async ({ page }) => {
  const counts = await prepare(page, async () => {
    throw Error('DDL 不可见')
  })
  await page.keyboard.press('Meta+k')
  const search = page.getByLabel('搜索图谱对象和字段')
  await search.fill('my_draft.keep_me')
  await search.press('Enter')
  await expect(button(page, '字段 my_draft.keep_me')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Control+k')
  await search.fill('sales.orders.amount')
  await search.press('Enter')
  await expect(page.getByText('DDL 不可见')).toBeVisible()
  await page.getByLabel('对象定义与关联 SQL').selectOption({ label: '下游引用 · reports.daily' })
  await expect(page.getByLabel('对象 SQL 定义')).toContainText('SUM(amount)')
  expect(counts()).toEqual({ scans: 1, reads: 1 })
})

test('MySQL 存储过程保留原文、写入和读取来源，字段定位到实际投影', async ({ page }) => {
  const sql =
    'CREATE PROCEDURE refresh_sales() BEGIN\n-- 明细\nINSERT INTO daily (gross) SELECT SUM(amount) FROM orders;\nEND'
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'browse') return [['refresh_sales', null, '']]
    if (r.action === 'objectSource') return sql
    if (r.action === 'lineageMetadata')
      return {
        kind: 'table',
        columns: columns(r.table.name === 'orders' ? 'amount' : 'gross'),
        dependencies: [],
      }
    if (r.action === 'ddl') return 'CREATE TABLE ' + r.table.name + ' (gross int)'
    throw Error(r.action)
  })
  await button(page, '血缘分析').click()
  await button(page, '扫描').click()
  await button(page, '全库血缘扫描').click()
  await button(page, 'main.refresh_sales').click()
  const definition = page.getByLabel('对象 SQL 定义')
  await expect(definition).toContainText('CREATE PROCEDURE')
  await button(page, '字段血缘').click()
  await button(page, '字段 main.refresh_sales.gross').click()
  await expect(definition.locator('.lineage-mark')).toHaveText('SUM(amount)')
  await button(page, 'main.daily').click()
  await page.getByLabel('对象定义与关联 SQL').selectOption({ label: '写入来源 · main.refresh_sales' })
  await expect(definition.locator('.lineage-mark')).toHaveText('daily')
})

test('建表和物化视图副本保留字段位置，过程体只静态分析取数语句', async ({ page }) => {
  const { analyzeDraft } = await import('../src/lineage/draft')
  const table = analyzeDraft(ddl, 'postgres')
  expect(table.nodes[0].fields.map((f) => f.name)).toEqual(['region', 'amount'])
  const mv = 'CREATE MATERIALIZED VIEW "reports"."summary" AS\n' + view
  const result = analyzeDraft(mv, 'postgres')
  const range = result.nodes.find((n) => n.kind === 'view')!.fields[1].ranges![0]
  expect(mv.slice(range.from, range.to)).toBe('SUM(amount) AS revenue')
  const pg =
    'CREATE PROCEDURE reports.refresh() LANGUAGE plpgsql AS $$\nBEGIN\n INSERT INTO reports.target (total) SELECT SUM(amount) FROM sales.orders;\nEND; $$'
  const draft = analyzeDraft(pg, 'postgres')
  const expr = draft.nodes.find((n) => n.name === 'target')?.fields[0].ranges?.[0]
  expect(pg.slice(expr?.from, expr?.to)).toBe('SUM(amount)')
  await prepare(page)
  await button(page, 'sales.orders').click()
  await button(page, '编辑并分析').click()
  await expect(page.getByLabel('血缘 SQL')).toContainText('CREATE TABLE')
  await button(page, '字段血缘').click()
  await button(page, '字段 sales.orders.amount').click()
  await expect(page.getByLabel('血缘 SQL').locator('.lineage-mark')).toHaveText('"amount"')
})

test('在编辑器里点表名定位画布，选中 CTE 时标出整段定义', async ({ page }) => {
  await page.goto('/')
  await button(page, '血缘分析').click()
  const editor = page.getByLabel('血缘 SQL')
  await editor.click()
  await page.keyboard.insertText('WITH paid AS (SELECT amount FROM orders) SELECT amount FROM paid')
  await button(page, '静态分析').click()
  await button(page, 'paid').click()
  await expect(editor.locator('.lineage-mark')).toContainText('paid AS (SELECT amount FROM orders)')
  await editor.getByText('orders', { exact: true }).click()
  await expect(button(page, 'orders')).toHaveAttribute('aria-pressed', 'true')
})
