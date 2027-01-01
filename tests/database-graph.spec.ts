import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('独立血缘图谱直接扫描数据库，刷新替换旧结果，保留 SQL 分析草稿且不写入图谱库', async ({ page }) => {
  let name = 'old_sales'
  let requests = 0
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') {
      if (r.group !== 'views') return []
      requests++
      return [[name, 'VIEW']]
    }
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition') return 'SELECT amount FROM orders'
    if (r.action === 'lineageMetadata')
      return r.table.name === name
        ? {
            kind: 'view',
            columns: [{ name: 'amount', ty: 'numeric' }],
            dependencies: [{ schema: 'main', name: 'orders' }],
          }
        : { kind: 'table', columns: [{ name: 'amount', ty: 'numeric' }], dependencies: [] }
    throw Error(r.action)
  })
  const click = (s: string) => button(page, s).click({ timeout: 3000 })
  await click('血缘分析')
  await page.getByLabel('血缘 SQL').click()
  await page.keyboard.insertText('SELECT amount FROM draft_orders')
  await click('静态分析')
  await expect(button(page, 'draft_orders')).toBeVisible()
  await click('血缘图谱')
  await expect(page.getByLabel('图谱数据库')).toHaveValue('main')
  await expect(page.getByLabel('血缘 SQL')).toHaveCount(0)
  await click('全库血缘扫描')
  await expect(button(page, 'main.old_sales')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'draft_orders')).toHaveCount(0)
  await expect(button(page, '全局血缘图谱')).toHaveCount(0)
  await click('血缘分析')
  await expect(page.getByLabel('血缘 SQL')).toContainText('SELECT amount FROM draft_orders')
  await expect(button(page, '全局血缘图谱')).toHaveCount(0)
  await click('血缘图谱')
  await expect(button(page, 'main.old_sales')).toBeVisible()
  name = 'new_sales'
  await click('刷新图谱')
  await expect(button(page, 'main.new_sales')).toBeVisible()
  await expect(button(page, 'main.old_sales')).toHaveCount(0)
  expect(requests).toBe(2)
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain(
    'helios-lineage',
  )
  expect(await page.pageErrors()).toEqual([])
})

test('切库取消前一次扫描，迟到响应不串库，断开连接后移除旧图', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const hits: string[] = []
  await connectTestSession(
    page,
    async (r, db) => {
      if (r.action === 'objects') return r.group === 'views' ? [['monthly', 'VIEW']] : []
      if (r.action === 'browse') return []
      if (r.action === 'lineageMetadata') {
        hits.push(db + '.' + r.table.name)
        if (db === 'main') await pending
        const view = r.table.name === 'monthly'
        return {
          kind: view ? 'view' : 'table',
          columns: [{ name: 'amount', ty: 'numeric' }],
          dependencies: view ? [{ name: 'orders', schema: db }] : [],
        }
      }
      if (r.action === 'viewDefinition') return 'SELECT amount FROM orders'
      throw Error(r.action)
    },
    'mysql',
    ['main', 'reporting'],
  )
  await button(page, '血缘图谱').click()
  await button(page, '全库血缘扫描').click()
  await expect.poll(() => hits).toEqual(['main.monthly'])
  await page.getByLabel('图谱数据库').selectOption('reporting')
  await button(page, '全库血缘扫描').click()
  await expect(button(page, 'reporting.monthly')).toBeVisible()
  release()
  await page.getByLabel('搜索图谱对象和字段').fill('amount')
  await button(page, '图谱定位 reporting.monthly.amount').click()
  await expect(button(page, '字段 reporting.orders.amount')).toHaveClass(/linked/)
  await expect(button(page, 'main.monthly')).toHaveCount(0)
  expect(hits).toEqual(['main.monthly', 'reporting.monthly', 'reporting.orders'])
  await button(page, '数据库连接').click()
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('断开连接', { exact: true }).click()
  await button(page, '血缘图谱').click()
  await expect(page.getByText('连接数据库后查看血缘图谱')).toBeVisible()
  await expect(page.getByLabel('血缘画布')).toHaveCount(0)
  await expect(page.getByText('reporting.monthly')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})
