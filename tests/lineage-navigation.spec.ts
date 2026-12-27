import { expect, test, type Page } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'
import { fieldGraph } from '../src/lineage/fields'
import { destinations, fieldPath } from '../src/lineage/navigation'

const fork = `WITH daily AS (SELECT amount AS base, amount * 0.8 AS net, tax FROM orders)
  SELECT SUM(base) AS gross, SUM(net) AS total, SUM(net + tax) AS charged FROM daily`

function diagram(sql: string) {
  const { nodes } = analyze(sql, 'mysql')
  const graph = fieldGraph(nodes)
  const get = (name: string, field: string) =>
    graph.find(nodes.find((node) => node.name === name)!.id, field)!
  return { graph, get }
}

test('分支和汇合按字段搜索终点，跳过重复终点、循环和未确认的源头', () => {
  const { graph, get } = diagram(fork)
  const start = get('orders', 'amount')
  const end = get('查询结果', 'charged')
  expect(destinations(graph, start, 'down', true).map((path) => graph.label(path.at(-1)!))).toEqual([
    '查询结果.gross',
    '查询结果.total',
    '查询结果.charged',
  ])
  expect(destinations(graph, end, 'up', true).map((path) => graph.label(path.at(-1)!))).toEqual([
    'orders.amount',
    'orders.tax',
  ])
  expect(fieldPath(graph, [start])).toEqual([start])
  const joined = diagram('WITH c AS (SELECT x AS a, x AS b FROM t) SELECT a + b AS combined FROM c')
  expect(destinations(joined.graph, joined.get('t', 'x'), 'down', true)).toHaveLength(1)
  const cycle = diagram('INSERT INTO b (id) SELECT id FROM a; INSERT INTO a (id) SELECT id FROM b')
  expect(destinations(cycle.graph, cycle.get('a', 'id'), 'down', true)).toEqual([])
  expect(fieldPath(cycle.graph, [cycle.get('a', 'id')])).toHaveLength(2)
  const unknown = diagram('WITH t AS (SELECT id FROM a JOIN b ON a.id = b.id) SELECT id FROM t')
  expect(destinations(unknown.graph, unknown.get('查询结果', 'id'), 'up', true)).toEqual([])
})

async function navigate(page: Page, sql?: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('血缘 SQL')
  const row = (name: string) => button('字段 ' + name)
  const trail = page.getByRole('navigation', { name: '字段路径' })
  const details = page.getByLabel('血缘详情')
  await page.goto('/')
  await button('血缘分析').click()
  await button('字段血缘').click()
  if (sql) {
    await editor.click()
    await editor.press('Meta+a')
    await page.keyboard.insertText(sql)
    await button('静态分析').click()
  }
  await page.getByRole('region', { name: '血缘画布' }).waitFor()
  return { button, row, trail, details, editor }
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([])
})

test('悬停可直接跳转，行、路径、快捷键和历史记录联动', async ({ page }) => {
  const { button, row, trail, details } = await navigate(page)
  await row('paid_orders.amount').hover()
  await expect(button('下游 paid_orders.amount')).toHaveText('1')
  await button('下游 paid_orders.amount').click()
  await expect(row('sales.total')).toBeFocused()
  await expect(trail.getByRole('button')).toHaveText([
    'paid_orders.amount',
    'sales.total',
    '查询结果.revenue',
  ])
  await page.keyboard.press('Alt+ArrowRight')
  await expect(row('查询结果.revenue')).toBeFocused()
  await expect(details.locator('tr.highlight')).toContainText('sales.total')
  await page.keyboard.press('Meta+[')
  await expect(row('sales.total')).toBeFocused()
  await page.keyboard.press('Meta+]')
  await expect(row('查询结果.revenue')).toBeFocused()
  await page.keyboard.press('Alt+Shift+ArrowLeft')
  await expect(row('paid_orders.amount')).toBeFocused()
  await page.keyboard.press('Alt+Shift+ArrowRight')
  await expect(row('查询结果.revenue')).toBeFocused()
  await button('后退').click()
  await expect(row('paid_orders.amount')).toBeFocused()
  await button('前进').click()
  await button('上游 查询结果.revenue').click()
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(row('paid_orders.amount')).toBeFocused()
  await button('后退').click()
  await button('定位 查询结果.revenue').click()
  await expect(button('前进')).toBeDisabled()
  await expect(row('查询结果.revenue')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trail).toHaveCount(0)
})

test('多上下游弹层、沿途表达式和跨层跳转保留选定分支', async ({ page }) => {
  const { button, row, trail } = await navigate(page, fork)
  await row('orders.amount').click()
  await expect(button('下游 orders.amount')).toHaveText('2')
  await button('下游 orders.amount').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('选择下游字段')
  await expect(dialog).toContainText('0.8')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(row('daily.net')).toBeFocused()
  await button('下游 daily.net').click()
  await button('跳转到 查询结果.charged').click()
  await expect(trail.getByRole('button')).toHaveText(['orders.amount', 'daily.net', '查询结果.charged'])
  await expect(page.locator('.wire.route')).toHaveCount(2)
  await button('沿途表达式').click()
  await expect(dialog).toContainText('0.8')
  await expect(dialog).toContainText('SUM')
  await expect(dialog).toContainText('其他关联字段')
  await page.keyboard.press('Escape')
  await button('最初上游').click()
  await expect(dialog).toHaveAccessibleName('选择最初上游')
  await button('跳转到 orders.tax').click()
  await expect(trail.getByRole('button')).toHaveText(['orders.tax', 'daily.tax', '查询结果.charged'])
  await button('后退').click()
  await expect(trail.getByRole('button')).toHaveText(['orders.amount', 'daily.net', '查询结果.charged'])
  await button('定位 orders.amount').click()
  await button('最终下游').click()
  await expect(dialog).toHaveAccessibleName('选择最终下游')
  await expect(dialog.getByRole('button', { name: /^跳转到/ })).toHaveCount(3)
  await button('跳转到 查询结果.gross').click()
  await expect(trail.getByRole('button')).toHaveText(['orders.amount', 'daily.base', '查询结果.gross'])
  await expect(button('最终下游')).toBeDisabled()
})

test('只看相关隐藏无关节点和行，恢复全图、重分析与切换层级不会残留旧跳转', async ({ page }) => {
  const { row, button, details, editor, trail } = await navigate(page)
  await row('查询结果.revenue').click()
  await button('只看相关').click()
  await expect(page.locator('.field-row')).toHaveText(['amount', 'total', 'revenue'])
  await expect(page.locator('.wire')).toHaveCount(2)
  await expect(row('customers.city')).toHaveCount(0)
  await expect(details.locator('tbody tr')).toHaveCount(1)
  await button('最初上游').click()
  await expect(row('paid_orders.amount')).toBeFocused()
  await expect(details.locator('tbody tr')).toHaveCount(1)
  await button('最终下游').click()
  await button('只看相关').click()
  await expect(row('customers.city')).toBeVisible()
  await expect(details.locator('tbody tr')).toHaveCount(2)
  await button('表级血缘').click()
  await expect(trail).toHaveCount(0)
  await button('字段血缘').click()
  await expect(button('后退')).toBeDisabled()
  await row('查询结果.city').click()
  await button('最初上游').click()
  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('SELECT 1 AS constant')
  await button('静态分析').click()
  await row('查询结果.constant').click()
  for (const name of ['后退', '前进', '最初上游', '最终下游']) await expect(button(name)).toBeDisabled()
})

test('同名目标按序区分，搜索结果和键盘选择精确到列', async ({ page }) => {
  const cols = ['x AS same', 'x*2 AS same', ...Array.from({ length: 8 }, (_, i) => 'x AS dest_' + i)]
  const { row, button, details } = await navigate(page, 'SELECT ' + cols.join(',') + ' FROM t')
  await row('t.x').click()
  await button('下游 t.x').click()
  const filter = page.getByRole('textbox', { name: '筛选目标字段' })
  await expect(filter).toBeFocused()
  await filter.fill('same')
  await expect(page.getByRole('button', { name: /^跳转到/ })).toHaveCount(2)
  await button('跳转到 查询结果.same · 2').click()
  await expect(details.locator('tr.highlight')).toContainText('* 2')
  await button('最初上游').click()
  await button('下游 t.x').click()
  await filter.fill('dest_5')
  await filter.press('Enter')
  await expect(row('查询结果.dest_5')).toBeFocused()
})

test('关闭面板与过滤后保持快捷键，清除高亮可后退，SQL 编辑器内不触发画布跳转', async ({ page }) => {
  const { button, row, trail, editor } = await navigate(page)
  await row('sales.total').click()
  await button('只看相关').click()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(row('查询结果.revenue')).toBeFocused()
  await button('沿途表达式').click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(row('sales.total')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trail).toHaveCount(0)
  await button('后退').click()
  await expect(row('sales.total')).toBeFocused()
  await editor.click()
  await editor.press('Alt+ArrowRight')
  await expect(row('sales.total')).toHaveAttribute('aria-pressed', 'true')
})

test('长路径平滑定位保留缩放，系统减弱动态效果时立即完成', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { button, row } = await navigate(
    page,
    `WITH c1 AS (SELECT cost FROM orders),
      c2 AS (SELECT cost FROM c1), c3 AS (SELECT cost FROM c2),
      c4 AS (SELECT cost FROM c3), c5 AS (SELECT cost FROM c4)
      SELECT cost FROM c5`,
  )
  await row('orders.cost').click()
  await button('实际大小').click()
  const scene = page.locator('.lineage-graph .scene')
  await expect(row('查询结果.cost')).not.toBeInViewport()
  await button('最终下游').click()
  await expect(row('查询结果.cost')).toBeInViewport({ ratio: 1 })
  await expect(scene).not.toHaveCSS('transition-duration', '0s')
  await expect(button('实际大小')).toHaveText('100%')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('最初上游').click()
  await expect(scene).toHaveCSS('transition-duration', '0s')
  await expect(row('orders.cost')).toBeInViewport({ ratio: 1 })
  await expect(button('实际大小')).toHaveText('100%')
})

test('补充通配符后可沿绿色字段线跳转，切回静态清空导航并禁用旧目标', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const { button, row, details, trail } = await navigate(page, 'SELECT o.* FROM orders o')
  await button('连接演示库').click()
  await button('补充元数据').click()
  await row('orders.amount').click()
  await button('下游 orders.amount').click()
  await expect(row('查询结果.amount')).toBeFocused()
  await button('只看相关').click()
  await expect(page.locator('.wire.database')).toHaveCount(1)
  await expect(details.locator('tr.highlight')).toContainText('orders.amount')
  await button('仅看静态').click()
  await expect(trail).toHaveCount(0)
  await expect(button('后退')).toBeDisabled()
  await expect(row('查询结果.*')).toBeVisible()
  await expect(page.locator('.jump')).toHaveCount(0)
})

test('字段数量显示在连线两端，悬停和选中时名称与类型保持对齐', async ({ page }) => {
  const { row, button } = await navigate(page)
  await button('连接演示库').click()
  await button('补充元数据').click()
  await row('main.orders.amount').waitFor()
  const source = row('paid_orders.amount')
  const type = source.locator('.type')
  await expect(type).toBeVisible()
  const label = source.locator('code')
  const left = (await label.boundingBox())!.x
  await source.hover()
  const port = button('下游 paid_orders.amount')
  await expect(port).toHaveCSS('opacity', '1')
  await expect(port).toHaveText('1')
  await expect(type).toBeVisible()
  expect((await label.boundingBox())!.x).toBeCloseTo(left)
  const typeBox = (await type.boundingBox())!
  expect((await port.boundingBox())!.x).toBeGreaterThan(typeBox.x + typeBox.width)
  await source.click()
  await page.mouse.move(10, 10)
  await expect(port).toHaveCSS('opacity', '0')
  await expect(type).toBeVisible()
  expect((await label.boundingBox())!.x).toBeCloseTo(left)
  await expect(button('直接上游 0 个字段')).toBeDisabled()
  await button('直接下游 1 个字段').click()
  const middle = row('sales.total')
  await expect(middle).toBeFocused()
  const midName = middle.locator('code')
  const before = (await midName.boundingBox())!.x
  await middle.hover()
  const input = button('上游 sales.total')
  const inputBox = (await input.boundingBox())!
  expect(inputBox.x + inputBox.width).toBeLessThan(before)
  expect((await midName.boundingBox())!.x).toBeCloseTo(before)
  await input.hover()
  await expect(input.locator('svg')).toHaveCSS('opacity', '1')
  await input.click()
  await expect(source).toBeFocused()
})

test('窄窗口下数量与缩放控件分离，多位数跳转支持选择且缩放不改变字号', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const list = Array.from({ length: 12 }, (_, i) => 'amount AS out_' + i)
  const { row, button } = await navigate(page, 'SELECT ' + list.join(', ') + ' FROM orders')
  await row('orders.amount').click()
  const bar = page.getByRole('group', { name: '直接关联字段' })
  const zoom = page.getByRole('group', { name: '画布操作' })
  const multi = button('直接下游 12 个字段')
  await expect(multi).toHaveAttribute('aria-haspopup', 'dialog')
  await expect(bar).toBeInViewport({ ratio: 1 })
  const box = (await bar.boundingBox())!
  expect(box.x + box.width).toBeLessThan((await zoom.boundingBox())!.x)
  const number = multi.locator('strong')
  await expect(number).toHaveText('12')
  const height = (await number.boundingBox())!.height
  await button('放大').click()
  expect((await number.boundingBox())!.height).toBe(height)
  await multi.click()
  await expect(page.getByRole('dialog')).toHaveAccessibleName('选择下游字段')
  await button('跳转到 查询结果.out_10').click()
  await expect(row('查询结果.out_10')).toBeFocused()
  await expect(button('直接下游 0 个字段')).toBeDisabled()
  await button('直接上游 1 个字段').click()
  await expect(row('orders.amount')).toBeFocused()
  await button('清除高亮').click()
  await expect(bar).toHaveCount(0)
})
