import { openLineage, traceSql } from './lineage-input'
import { expect, test, type Page } from '@playwright/test'

async function workspace(page: Page, sql = traceSql, connected = false) {
  await openLineage(page, sql, connected)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('血缘 SQL')
  await button('字段血缘').click()
  const canvas = page.getByLabel('血缘画布')
  await canvas.waitFor()
  const details = page.getByLabel('血缘详情')
  return { editor, button, canvas, details }
}
test.afterEach(async ({ page }) => expect((await page.pageErrors()).map((e) => e.message)).toEqual([]))

test('血缘详情独立停靠在画布右侧，调宽和手动收起后仍跟随字段选择', async ({ page }) => {
  const { button, canvas, editor, details } = await workspace(page)
  const graph = (await canvas.boundingBox())!
  const side = (await details.boundingBox())!
  expect(side.x).toBeGreaterThan(graph.x + graph.width)
  expect(side.height).toBeGreaterThan(graph.height)
  expect(side.width).toBeGreaterThanOrEqual(340)
  expect(side.width).toBeLessThanOrEqual(380)
  const divider = page.getByRole('separator', { name: '详情面板宽度' })
  await divider.press('ArrowLeft')
  const wider = (await details.boundingBox())!.width
  expect(wider).toBeGreaterThan(side.width)
  await button('收起详情').click()
  await button('字段 查询结果.revenue').click()
  await expect(details).not.toBeVisible()
  expect((await canvas.boundingBox())!.width).toBeGreaterThan(graph.width)
  await button('专注看图').click()
  await expect(editor).not.toBeVisible()
  await button('退出专注模式').click()
  await expect(details).not.toBeVisible()
  await button('展开详情').click()
  await expect(details).toContainText('查询结果.revenue')
  expect((await details.boundingBox())!.width).toBe(wider)
  await button('收起 SQL 面板').click()
  await expect(details).toBeVisible()
  await expect(editor).not.toBeVisible()
})

test('展开详情后，手动放大的画布仍能看到选中字段并保持缩放', async ({ page }) => {
  const { button } = await workspace(page)
  await button('收起详情').click()
  const selected = button('字段 查询结果.revenue')
  await selected.click()
  await button('实际大小').click()
  await expect(selected).toBeInViewport({ ratio: 1 })
  await button('展开详情').click()
  await expect(selected).toBeInViewport({ ratio: 1 })
  await expect(button('实际大小')).toHaveText('100%')
})

test('展开流向图时缩窄窗口，仍可查看和关闭大图', async ({ page }) => {
  const { button, details } = await workspace(page)
  await button('字段 查询结果.revenue').click()
  await button('字段流向').click()
  await button('展开流向图').click()
  const dialog = page.getByRole('dialog', { name: '字段流向' })
  await page.setViewportSize({ width: 880, height: 560 })
  await expect(details).not.toBeVisible()
  await expect(dialog).toBeInViewport({ ratio: 1 })
  await dialog.getByRole('button', { name: '关闭' }).click()
  await button('展开详情').click()
  await expect(details.getByRole('region', { name: '字段流向图' })).toBeVisible()
})

test('单链只显示一张图，点击 SQL 与字段双向定位，切换静态补充后保留选择', async ({ page }) => {
  const { editor, button, details } = await workspace(page, traceSql, true)
  const target = button('字段 查询结果.revenue')
  await target.click()
  await page.mouse.move(10, 10)
  await expect(editor.locator('.lineage-mark')).toContainText('SUM(s.total) AS revenue')
  await expect(details.getByRole('region', { name: '字段流向图' })).toHaveCount(0)
  await button('补充元数据').click()
  await expect(button('仅看静态')).toBeVisible()
  await expect(target).toHaveAttribute('aria-pressed', 'true')
  await button('仅看静态').click()
  await expect(target).toHaveAttribute('aria-pressed', 'true')
  await editor.getByText('total', { exact: true }).first().click()
  await expect(button('字段 sales.total')).toHaveAttribute('aria-pressed', 'true')
  await button('字段流向').click()
  await expect(details.getByRole('region', { name: '字段流向图' })).toBeVisible()
  await button('专注看图').click()
  await expect(editor).not.toBeVisible()
  await expect(details).not.toBeVisible()
  await button('退出专注模式').click()
  await expect(editor).toBeVisible()
})
test('窄详情栏完整展示长表达式和直接来源，诊断可定位回 SQL', async ({ page }) => {
  const column = 'a_long_column_name_'.repeat(4)
  const { button, details, editor } = await workspace(
    page,
    `SELECT SUM(${column} * 0.80) AS net FROM orders WHERE status = 'paid'`,
  )
  const divider = page.getByRole('separator', { name: '详情面板宽度' })
  const handle = (await divider.boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 30)
  await page.mouse.down()
  await page.mouse.move(handle.x + 110, handle.y + 30)
  await page.mouse.up()
  await button('字段 查询结果.net').click()
  await expect(details).toContainText('聚合')
  await expect(details).toContainText('WHERE')
  const source = details.getByRole('button', { name: 'orders.' + column, exact: true })
  await expect(source).toBeInViewport({ ratio: 1 })
  const formula = details.getByText(/^SUM\(/)
  await expect(formula).toBeInViewport({ ratio: 1 })
  expect((await source.boundingBox())!.y).toBeGreaterThan((await formula.boundingBox())!.y)
  await expect(details.getByRole('table', { name: 'SQL 静态字段' })).toBeInViewport({ ratio: 1 })
  await button('收起 SQL 面板').click()
  await button('诊断').click()
  await details.getByRole('button', { name: /第 1 句/ }).click()
  await expect(editor).toBeVisible()
  await expect(editor.locator('.lineage-mark')).toContainText('SELECT')
})
test('值来源与间接影响分开显示，支持筛选与导出', async ({ page }) => {
  const { button, canvas, details } = await workspace(
    page,
    "SELECT SUM(amount) AS revenue, COUNT(*) AS n FROM orders WHERE status='paid'",
  )
  await button('字段 orders.status').click()
  await expect(details).toContainText('WHERE')
  await expect(canvas.locator('.wire')).toHaveCount(1)
  await button('影响条件').click()
  await expect(canvas.locator('.wire.conditional')).toHaveCount(2)
  await button('影响分析').click()
  await expect(details.getByRole('table', { name: '影响清单' })).toContainText('查询结果.revenue')
  await details.getByLabel('筛选影响对象').fill('revenue')
  await expect(details.locator('tbody tr')).toHaveCount(1)
  const downloaded = page.waitForEvent('download')
  await button('导出 CSV').click()
  expect((await downloaded).suggestedFilename()).toBe('Helios-impact.csv')
})
test('影响清单按层显示路径，从右栏选中上游后继续追溯', async ({ page }) => {
  const { button, details } = await workspace(page)
  await button('字段 查询结果.revenue').click()
  await button('影响分析').click()
  await details.getByLabel('影响方向').selectOption('up')
  const list = details.getByRole('table', { name: '影响清单' })
  await expect(list.getByRole('rowgroup', { name: '第 1 层' })).toContainText('sales.total')
  const second = list.getByRole('rowgroup', { name: '第 2 层' })
  await expect(second).toContainText('经由 sales.total')
  await expect(second).toContainText('paid_orders.amount')
  await list.getByRole('button', { name: 'sales.total', exact: true }).click()
  await expect(button('字段 sales.total')).toHaveAttribute('aria-pressed', 'true')
  await expect(details.getByLabel('影响方向')).toHaveValue('up')
  await expect(list.getByRole('rowgroup', { name: '第 1 层' })).toContainText('paid_orders.amount')
})
test('视图可选择按定义穿透，树上可单独反查可见消费者', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'helios.library',
      JSON.stringify([
        { title: '本地引用检查', sql: 'SELECT id FROM orders', id: 'test-mysql', db: 'main', key: 'check' },
      ]),
    ),
  )
  const { button, canvas, details } = await workspace(page, traceSql, true)
  await button('数据库补充').click()
  await page.getByLabel('解析视图定义').check()
  await button('补充元数据').click()
  await expect(canvas.locator('.wire.database')).toHaveCount(8)
  await button('字段 查询结果.revenue').click()
  await expect(button('字段 main.orders.amount')).toHaveClass(/linked/)
  await button('数据库连接').click()
  await page.getByText('orders', { exact: true }).click({ button: 'right' })
  await button('查看依赖与影响').click()
  await button('替换').click()
  await expect(details.getByRole('table', { name: '影响清单' })).toContainText('main.paid_orders')
  await expect(canvas.getByRole('button', { name: '查询结果' })).toHaveCount(0)
  await button('查本地引用').click()
  await expect(details).toContainText('本地引用检查')
  await details.getByRole('button', { name: '本地引用检查' }).click()
  await expect(page.getByRole('dialog')).toContainText('FROM orders')
  await page.keyboard.press('Escape')
  await details.locator('input[type=file]').setInputFiles([
    { name: 'sales.sql', mimeType: 'text/plain', buffer: Buffer.from('SELECT amount FROM orders') },
    { name: 'other.sql', mimeType: 'text/plain', buffer: Buffer.from('SELECT id FROM archive.orders') },
    { name: 'bad.sql', mimeType: 'text/plain', buffer: Buffer.from('SELECT * FROM') },
  ])
  await expect(details).toContainText('sales.sql')
  await expect(details).not.toContainText('other.sql')
  await expect(details).toContainText('跳过 1 份')
  await button('返回 SQL 编辑器').click()
  await expect(page.getByLabel('血缘 SQL').locator('.cm-placeholder')).toBeVisible()
  await expect(canvas).toHaveCount(0)
})
test('错误字段的核实状态在画布与诊断里一致', async ({ page }) => {
  const { button, canvas, details } = await workspace(
    page,
    'SELECT o.amunt AS revenue,o.amount AS actual FROM orders o',
    true,
  )
  await button('补充元数据').click()
  await expect(button('字段 orders.amunt')).toContainText('目录未匹配')
  await expect(canvas.locator('.wire.uncertain')).toHaveCount(1)
  await button('字段 查询结果.revenue').click()
  await expect(button('直接上游 0 个字段')).toBeDisabled()
  await details.getByRole('button', { name: /诊断/ }).click()
  await expect(details).toContainText('orders.amunt')
})
test('大图分批展开，未展开分支可以通过搜索直接定位', async ({ page }) => {
  const { button, canvas } = await workspace(
    page,
    Array.from({ length: 16 }, (_, i) => 'SELECT amount FROM store_' + i).join(' UNION ALL '),
  )
  await expect(canvas.locator('.field-card')).toHaveCount(5)
  await canvas.getByRole('button', { name: /展开更多/ }).click()
  await expect(canvas.locator('.field-card,.card')).toHaveCount(9)
  await button('搜索字段').click()
  await page.getByRole('textbox', { name: '搜索表名、字段名或备注' }).fill('store_15.amount')
  await page.getByRole('option', { name: 'store_15.amount' }).click()
  await expect(button('字段 store_15.amount')).toHaveAttribute('aria-pressed', 'true')
  await button('纵向布局').click()
  await expect(button('横向布局')).toBeVisible()
})
test('窄窗口保留所选路径和可操作的工具栏', async ({ page }) => {
  const { button, canvas, details } = await workspace(page, traceSql, true)
  await button('补充元数据').click()
  await button('字段 查询结果.revenue').click()
  await page.setViewportSize({ width: 880, height: 560 })
  await expect(details).not.toBeVisible()
  await expect(button('定位 查询结果.revenue')).toBeInViewport({ ratio: 0.98 })
  await expect(button('字段 查询结果.revenue')).toBeInViewport({ ratio: 0.98 })
  await expect(button('字段 sales.total')).toBeInViewport({ ratio: 0.98 })
  await expect(page.locator('.graph-head')).toBeVisible()
  expect(await page.locator('.graph-head').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  const width = (await canvas.boundingBox())!.width
  await button('展开详情').click()
  await expect(details).toBeInViewport({ ratio: 1 })
  await expect(details).toContainText('查询结果.revenue')
  expect((await canvas.boundingBox())!.width).toBe(width)
  await page.keyboard.press('Escape')
  await expect(details).not.toBeVisible()
  await button('展开详情').click()
  await details.getByRole('button', { name: 'sales.total', exact: true }).click()
  await expect(details).not.toBeVisible()
  await expect(button('字段 sales.total')).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 1440, height: 800 })
  await expect(details).toBeVisible()
})
test('快照可导出和比较，运行事件导入不会自动连接数据库', async ({ page }) => {
  const { button } = await workspace(page)
  await button('血缘导入、导出与对比').click()
  const downloaded = page.waitForEvent('download')
  await button('保存快照').click()
  const file = await downloaded
  expect(file.suggestedFilename()).toBe('Helios-lineage.json')
  const svg = page.waitForEvent('download')
  await button('导出 SVG 图').click()
  expect((await svg).suggestedFilename()).toBe('Helios-lineage.svg')
  const input = page.locator('dialog input[type=file]')
  await input.setInputFiles(await file.path())
  await expect(page.getByRole('dialog')).toContainText('新增 0 项，移除 0 项')
  const chooser = page.waitForEvent('filechooser')
  await button('导入运行事件').click()
  await (
    await chooser
  ).setFiles({
    name: 'event.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        eventType: 'COMPLETE',
        eventTime: '2026-03-17T00:00:00Z',
        run: { runId: '123' },
        job: { name: 'report', namespace: 'jobs' },
        inputs: [{ name: 'orders', namespace: 'mysql' }],
        outputs: [{ name: 'sales', namespace: 'bi' }],
      }),
    ),
  })
  await button('导入').click()
  await expect(button('jobs.report')).toBeVisible()
  await expect(button('bi.sales')).toBeVisible()
  await button('返回 SQL 编辑器').click()
  await expect(page.getByLabel('血缘 SQL').locator('.cm-placeholder')).toBeVisible()
  await expect(page.getByLabel('血缘画布')).toHaveCount(0)
})
