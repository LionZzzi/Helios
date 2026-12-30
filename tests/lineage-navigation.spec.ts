import { openLineage, traceSql } from './lineage-input'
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
  const ordered = diagram('INSERT INTO b (id) SELECT id FROM a; INSERT INTO a (id) SELECT id FROM b')
  const startVersion = ordered.get('a', 'id')
  const [route] = destinations(ordered.graph, startVersion, 'down', true)
  expect(ordered.graph.label(route.at(-1)!)).toBe('a · 第 2 句.id')
  // A real cycle, independent of the sequential statement model.
  const cycle = diagram('SELECT id FROM a')
  const input = cycle.get('a', 'id'),
    output = cycle.get('查询结果', 'id')
  cycle.graph.down.set(output, [input])
  cycle.graph.up.set(input, [output])
  expect(destinations(cycle.graph, input, 'down', true)).toEqual([])
  expect(fieldPath(cycle.graph, [input])).toHaveLength(2)
  const unknown = diagram('WITH t AS (SELECT id FROM a JOIN b ON a.id = b.id) SELECT id FROM t')
  expect(destinations(unknown.graph, unknown.get('查询结果', 'id'), 'up', true)).toEqual([])
})

async function navigate(page: Page, sql = traceSql, connected = false) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('血缘 SQL')
  const row = (name: string) => button('字段 ' + name)
  const trail = page.getByRole('navigation', { name: '字段路径' })
  const details = page.getByLabel('血缘详情')
  await openLineage(page, sql, connected)
  await button('字段血缘').click()
  await page.getByRole('region', { name: '血缘画布' }).waitFor()
  return { button, row, trail, details, editor }
}

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([])
})

test('悬停可直接跳转，点击导航按钮时行、路径和历史记录联动', async ({ page }) => {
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
  await button('直接下游 1 个字段').click()
  await expect(row('查询结果.revenue')).toBeFocused()
  await expect(details.locator('tr.highlight')).toContainText('sales.total')
  await button('后退').click()
  await expect(row('sales.total')).toBeFocused()
  await button('前进').click()
  await expect(row('查询结果.revenue')).toBeFocused()
  await button('最初上游').click()
  await expect(row('paid_orders.amount')).toBeFocused()
  await button('最终下游').click()
  await expect(row('查询结果.revenue')).toBeFocused()
  await button('后退').click()
  await expect(row('paid_orders.amount')).toBeFocused()
  await button('前进').click()
  await button('上游 查询结果.revenue').click()
  await button('直接上游 1 个字段').click()
  await expect(row('paid_orders.amount')).toBeFocused()
  await button('后退').click()
  await button('定位 查询结果.revenue').click()
  await expect(button('前进')).toBeDisabled()
  await expect(row('查询结果.revenue')).toBeFocused()
  await button('清除高亮').click()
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

test('字段导航没有快捷键按钮或提示，原按键不会改变选中项或打开搜索', async ({ page }) => {
  const { button, row, trail } = await navigate(page)
  const output = page.locator('.lineage-output')
  await expect(button('字段导航快捷键')).toHaveCount(0)
  await expect(
    output.locator('[aria-keyshortcuts], [title*="⌘"], [title*="⌥"], [title*="Esc"]'),
  ).toHaveCount(0)
  await expect(output).not.toContainText('⌘F')
  await row('paid_orders.amount').click()
  await row('sales.total').click()
  await row('查询结果.revenue').click()
  await button('后退').click()
  await expect(button('前进')).toBeEnabled()
  await expect(button('后退')).toBeEnabled()
  for (const key of [
    'Alt+ArrowLeft',
    'Alt+ArrowRight',
    'Alt+Shift+ArrowLeft',
    'Alt+Shift+ArrowRight',
    'Meta+[',
    'Meta+]',
    'Control+[',
    'Control+]',
    'Escape',
    'Meta+f',
    'Control+f',
  ]) {
    await row('sales.total').press(key)
    await expect(row('sales.total')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await button('只看相关').click()
  await button('沿途表达式').click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(trail).toBeVisible()
  await button('清除高亮').click()
  await expect(trail).toHaveCount(0)
  await button('后退').click()
  await expect(row('sales.total')).toBeFocused()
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
  // Seven columns start in overview with both side panels open.
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'true')
  await button('收起详情').click()
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'false')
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
  const { button, row, details, trail } = await navigate(page, 'SELECT o.* FROM orders o', true)
  await button('补充元数据').click()
  await row('orders.amount').click()
  await button('下游 orders.amount').click()
  await expect(row('查询结果.amount')).toBeFocused()
  await button('只看相关').click()
  await expect(page.locator('.wire.database')).toHaveCount(1)
  await button('展开详情').click()
  await expect(details.locator('tr.highlight')).toContainText('orders.amount')
  await button('收起详情').click()
  await button('仅看静态').click()
  await expect(trail).toHaveCount(0)
  await expect(button('后退')).toBeDisabled()
  await expect(row('查询结果.*')).toBeVisible()
  await expect(page.locator('.jump')).toHaveCount(0)
})

test('字段数量显示在连线两端，悬停和选中时名称与类型保持对齐', async ({ page }) => {
  const { row, button } = await navigate(page, traceSql, true)
  await button('补充元数据').click()
  await button('收起 SQL 面板').click()
  await expect(page.getByLabel('分析设置')).toBeHidden()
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

const wide = `WITH sales AS (SELECT SUM(amount) AS total FROM paid_orders),
  rebates AS (SELECT SUM(amount) AS refunded FROM refunds)
  SELECT ${Array.from({ length: 120 }, (_, i) => 's.total AS c' + i).join(', ')},
    s.total - r.refunded AS net FROM sales s CROSS JOIN rebates r`

test('宽表自动概览，搜索净额后两条来源同时显示，检查中间步骤保留原来的分支', async ({ page }) => {
  const { button, details } = await navigate(page, wide)
  const canvas = page.getByRole('region', { name: '血缘画布' })
  const flow = page.getByRole('region', { name: '字段流向图' })
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'true')
  await expect(button('查询结果')).toContainText('121 个字段')
  await expect(canvas.locator('.field-row')).toHaveCount(0)
  const before = await canvas.locator('.scene').boundingBox()
  await button('查询结果').click()
  const input = page.getByRole('textbox', { name: '搜索表名、字段名或备注' })
  await expect(input).toBeFocused()
  await expect(button('显示更多')).toBeVisible()
  await input.fill('NET')
  await input.press('Enter')
  await expect(canvas.locator('.card.involved')).toHaveCount(5)
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(4)
  await expect(flow.getByRole('button')).toHaveCount(5)
  await expect(flow.locator('svg > path')).toHaveCount(4)
  await expect(flow.getByRole('button').first()).toBeInViewport({ ratio: 1 })
  await expect(details.locator('tr.highlight')).toContainText('refunded')
  await button('查看流向 sales 的 total').click()
  await expect(button('sales')).toHaveAttribute('aria-pressed', 'true')
  await expect(details.getByRole('row').filter({ hasText: 'total' })).toContainText('SUM')
  await expect(flow.getByRole('button')).toHaveCount(5)
  await expect(button('查看流向 rebates 的 refunded')).toBeVisible()
  await expect(button('返回追踪字段 查询结果.net')).toBeVisible()
  expect(await canvas.locator('.scene').boundingBox()).toEqual(before)
  await button('后退').click()
  await expect(button('查看流向 查询结果 的 net')).toHaveAttribute('aria-pressed', 'true')
  await button('只看相关').click()
  await expect(canvas.locator('.field-row')).toHaveCount(5)
  await button('只看相关').click()
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'true')
  await button('清除高亮').click()
  await expect(flow).toHaveCount(0)
})

test('全局搜索支持字段备注、表备注和同名输出，取消搜索保留当前路径', async ({ page }) => {
  const { button, row, details } = await navigate(
    page,
    'SELECT amount AS same, amount * 2 AS same FROM orders',
    true,
  )
  await button('补充元数据').click()
  await row('orders.amount').click()
  await button('搜索字段').click()
  const input = page.getByRole('textbox', { name: '搜索表名、字段名或备注' })
  await input.fill('订单明细 订单金额')
  const options = page.getByRole('listbox', { name: '匹配字段' }).getByRole('option')
  await expect(options).toHaveCount(1)
  await expect(options).toHaveAccessibleName('orders.amount')
  await input.fill('查询结果 订单金额')
  await expect(options).toHaveCount(2)
  await input.press('ArrowDown')
  await input.press('Enter')
  await expect(row('查询结果.same · 2')).toBeFocused()
  await expect(details.locator('tr.highlight')).toContainText('* 2')
  await button('搜索字段').click()
  await input.fill('missing')
  await expect(page.getByRole('dialog')).toContainText('没有匹配的字段')
  await input.press('Escape')
  await expect(row('查询结果.same · 2')).toHaveAttribute('aria-pressed', 'true')
  await button('仅看静态').click()
  await expect(page.getByRole('region', { name: '字段流向图' })).toHaveCount(0)
  await button('搜索字段').click()
  await input.fill('订单金额')
  await expect(options).toHaveCount(0)
})

test('右栏流向图独立平移缩放和放大查看，展开宽表后使用小地图拖动定位', async ({ page }) => {
  const { button, row } = await navigate(page, wide)
  const canvas = page.getByRole('region', { name: '血缘画布' })
  const flow = page.getByRole('region', { name: '字段流向图' })
  await button('搜索字段').click()
  const input = page.getByRole('textbox', { name: '搜索表名、字段名或备注' })
  await input.fill('查询结果.net')
  await input.press('Enter')
  const upper = await canvas.locator('.scene').boundingBox()
  const lower = flow.locator('.flow-scene')
  const start = (await lower.boundingBox())!
  await button('放大流向图').click()
  expect((await lower.boundingBox())!.width).toBeGreaterThan(start.width)
  await button('适应流向图').click()
  const fitted = (await lower.boundingBox())!
  const box = (await flow.boundingBox())!
  const x = box.x + 20,
    y = box.y + 20
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y + 9, { steps: 4 })
  await page.mouse.up()
  expect((await lower.boundingBox())!.x).toBeCloseTo(fitted.x + 40)
  expect(await canvas.locator('.scene').boundingBox()).toEqual(upper)
  await button('展开流向图').click()
  const dialog = page.getByRole('dialog', { name: '字段流向' })
  await expect(dialog).toBeVisible()
  expect((await flow.boundingBox())!.width).toBeGreaterThan(box.width)
  await button('查看流向 sales 的 total').click()
  await expect(dialog).toContainText('SUM')
  await button('返回追踪字段 查询结果.net').click()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await expect(flow).toBeVisible()
  expect((await flow.boundingBox())!.width).toBe(box.width)
  await button('实际大小').click()
  await expect(row('查询结果.net')).toBeInViewport({ ratio: 1 })
  const map = page.getByRole('group', { name: '血缘小地图' })
  await button('显示小地图').click()
  await expect(map).toBeVisible()
  const mini = (await map.locator('svg').first().boundingBox())!
  await page.mouse.move(mini.x + mini.width / 2, mini.y + mini.height - 3)
  await page.mouse.down()
  await page.mouse.move(mini.x + mini.width / 2, mini.y + 1, { steps: 5 })
  await page.mouse.up()
  await expect(row('查询结果.c0')).toBeInViewport()
  await expect(row('查询结果.net')).not.toBeInViewport()
  await button('隐藏小地图').click()
  await expect(map).toHaveCount(0)
  await button('显示小地图').click()
  await expect(map).toBeVisible()
  await button('适应画布').click()
  await expect(map).toHaveCount(0)
  await expect(flow).toBeVisible()
})

test('缩小自动折叠后仍能选字段，小窗口同时显示两条上游，放大保留选中行', async ({ page }) => {
  const { button, row } = await navigate(page, wide)
  await button('实际大小').click()
  for (let i = 0; i < 6; i++) await button('缩小').click()
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 880, height: 560 })
  await button('sales').click()
  await expect(page.getByRole('option', { name: 'sales.total' })).toBeVisible()
  await button('全部对象').click()
  await page.getByRole('textbox', { name: '搜索表名、字段名或备注' }).fill('net')
  await page.getByRole('option', { name: '查询结果.net' }).click()
  await button('展开详情').click()
  for (const name of ['paid_orders 的 amount', 'refunds 的 amount', '查询结果 的 net']) {
    await expect(button('查看流向 ' + name)).toBeInViewport({ ratio: 1 })
  }
  await button('查看流向 sales 的 total').click()
  await button('返回追踪字段 查询结果.net').click()
  await button('收起详情').click()
  await button('放大').click()
  await expect(row('查询结果.net')).toBeInViewport({ ratio: 1 })
  await expect(row('查询结果.net')).toHaveAttribute('aria-pressed', 'true')
})
