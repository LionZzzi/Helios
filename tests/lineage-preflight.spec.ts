import { expect, test } from '@playwright/test'
import { workspace } from './tree-session'
test('结构变更自动汇总目录传递、读写 SQL、条件与未核实范围，可核对语句并导出', async ({ page }) => {
  await page.addInitScript(() => {
    const cases = [
      ['销售查询', 'SELECT amount FROM orders'],
      ['导入订单', 'INSERT INTO orders(amount) SELECT total FROM staging'],
      ['旧写入', 'INSERT INTO orders(amount) VALUES(1)'],
      ['条件统计', 'SELECT count(*) FROM orders WHERE status=1'],
      ['另一个模式', 'SELECT amount FROM archive.orders'],
      ['未知引用', 'SELECT FROM ('],
    ]
    localStorage.setItem(
      'helios.library',
      JSON.stringify(
        cases.map(([title, sql]) => ({
          title,
          sql,
          id: 'fixture',
          db: 'shop',
          schema: 'public',
          key: title,
        })),
      ),
    )
  })
  const actions: string[] = []
  let csv = ''
  await page.exposeFunction('captureExport', (a: { content: string }) => {
    csv = a.content
    return true
  })
  const row = await workspace(page, 'postgres', (r) => {
    actions.push(r.action)
    const columns = ['id', 'amount', 'status'].map((name) => ({ name, ty: 'integer' }))
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'columns') return columns
    if (r.action === 'lineageMetadata')
      return r.table.name === 'orders'
        ? { kind: 'table', columns, dependencies: [] }
        : {
            kind: 'view',
            columns: [{ name: 'total', ty: 'integer' }],
            dependencies: [{ name: 'orders', schema: 'public' }],
          }
    if (r.action === 'viewDefinition') return 'SELECT SUM(amount) AS total FROM orders WHERE status=1'
    if (r.action === 'viewConsumers' && r.table.name === 'orders')
      return [{ schema: 'public', name: 'daily' }]
    return []
  })
  await row('orders').click({ button: 'right' })
  await page.locator('.db-menu').getByText('编辑结构').click()
  await page.getByLabel('字段名 amount', { exact: true }).fill('revenue')
  await page.getByTitle('删除字段 status').click()
  const entry = page.getByRole('button', { name: '变更影响预检' })
  await expect(entry).toContainText('写入 2', { timeout: 3500 })
  await entry.click()
  const dialog = page.getByRole('dialog', { name: '变更影响预检' })
  for (const t of [
    'amount → revenue',
    '删除 status',
    'public.daily.total',
    '销售查询',
    '导入订单',
    '条件统计',
    '旧写入',
    '未知引用',
    '待核实',
  ])
    await expect(dialog).toContainText(t)
  await expect(dialog).not.toContainText('另一个模式')
  await dialog.getByText('public.daily.total', { exact: true }).first().click()
  await expect(dialog.locator('pre')).toContainText('SELECT SUM(amount)', { timeout: 1400 })
  await dialog.getByText('导入订单', { exact: true }).click()
  await expect(dialog.locator('mark')).toContainText('INSERT INTO orders(amount)')
  await dialog.getByRole('button', { name: '导出 CSV' }).click()
  await expect.poll(() => csv).toContain('public.daily.total')
  expect(csv).toContain('未知引用')
  expect(actions).not.toContain('query')
  await dialog.getByTitle('关闭').click()
  await page.getByTitle('恢复字段 status').click()
  await page.getByLabel('字段名 amount', { exact: true }).fill('amount')
  await expect(entry).toHaveCount(0)
})
