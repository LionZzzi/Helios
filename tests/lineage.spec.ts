import { openLineage, traceSql } from './lineage-input'
import { connectTestSession } from './session'
import { test, expect, type Locator, type Page } from '@playwright/test'

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((e) => e.message)).toEqual([])
})

function moduleButton(page: Page, name: string) {
  return page.getByRole('navigation', { name: '主模块' }).getByRole('button', { name, exact: true })
}

function lineage(page: Page) {
  const area = page.getByRole('region', { name: '血缘工作区' })
  const button = (name: string | RegExp) => area.getByRole('button', { name, exact: true })
  return { area, button, editor: area.getByLabel('血缘 SQL'), details: area.getByLabel('血缘详情') }
}

async function replaceSql(editor: Locator, sql: string) {
  await editor.click()
  await editor.press('Meta+a')
  await editor.page().keyboard.insertText(sql)
}

test('拖动血缘画布不会选中左侧 SQL，松开后画布保持焦点', async ({ page }) => {
  await openLineage(page)
  const { area, editor } = lineage(page)
  const canvas = area.getByLabel('血缘画布')
  const scene = canvas.locator('.scene')
  const { x, y, width } = (await canvas.boundingBox())!
  const start = (await scene.boundingBox())!
  await editor.focus()
  await page.mouse.move(x + width / 2, y + 40)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 - 100, y + 100, { steps: 5 })
  await page.mouse.up()

  expect((await scene.boundingBox())!.x).toBeCloseTo(start.x - 100)
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
  await expect(canvas).toBeFocused()
})

test('血缘连线按箭头方向流动，关闭后保留箭头并记住选择', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openLineage(page, traceSql, true)
  const { area, button } = lineage(page)
  const wires = area.locator('.wires')
  const arrows = wires.locator('path[marker-end]')
  await expect(arrows).toHaveCount(3)
  const animations = () => wires.evaluate((svg) => svg.getAnimations({ subtree: true }).length)
  await expect.poll(animations).toBe(3)
  const [start, end] = await wires
    .locator('.flow')
    .first()
    .evaluate((flow) => {
      const [animation] = flow.getAnimations()
      animation.pause()
      return [100, 300].map((time) => {
        animation.currentTime = time
        return parseFloat(getComputedStyle(flow).strokeDashoffset)
      })
    })
  expect(end).toBeLessThan(start)

  await button('补充元数据').click()
  await expect(arrows).toHaveCount(4)
  await expect.poll(animations).toBe(4)
  await expect(wires.locator('.database .edge')).not.toHaveCSS('stroke-dasharray', 'none')

  await button('关闭连线动画').click()
  await expect.poll(animations).toBe(0)
  await expect(arrows).toHaveCount(4)
  await openLineage(page)
  await button('开启连线动画').click()
  await expect.poll(animations).toBe(3)
})

test('系统偏好减少动态效果时默认静止，仍可手动开启动画', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openLineage(page)
  const { area, button } = lineage(page)
  await expect(button('开启连线动画')).toBeVisible()
  const wires = area.locator('.wires')
  expect(await wires.evaluate((svg) => svg.getAnimations({ subtree: true }).length)).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(button('关闭连线动画')).toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('开启连线动画').click()
  await expect(button('关闭连线动画')).toBeVisible()
})

test('表级和字段级原地切换，对齐字段行并沿转换链高亮，保留动画开关', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openLineage(page)
  const { area, button, editor, details } = lineage(page)
  const canvas = area.getByLabel('血缘画布')
  const wires = canvas.locator('.wire')
  await expect(wires).toHaveCount(3)
  const sql = await editor.innerText()
  await expect(button('表级血缘')).toHaveAttribute('aria-pressed', 'true')
  await button('字段血缘').click()
  await expect(button('字段血缘')).toHaveAttribute('aria-pressed', 'true')
  await expect(wires).toHaveCount(4)
  await expect(wires.locator('.flow')).toHaveCount(4)
  await expect(canvas.locator('.field-row')).toHaveCount(8)

  const output = button('字段 查询结果.revenue')
  await output.click()
  await expect(output).toHaveAttribute('aria-pressed', 'true')
  await expect(canvas.locator('.field-row.linked')).toHaveText(['amount', 'total', 'revenue'])
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(2)
  await expect(details.locator('tr.highlight')).toContainText('sales.total')
  await button('放大').click()
  const alignment = await canvas.evaluate((el) => {
    const rows = [...el.querySelectorAll('.field-row')].map((row) => row.getBoundingClientRect())
    return [...el.querySelectorAll<SVGPathElement>('.edge')].every((path) => {
      const matrix = path.getScreenCTM()!
      const a = path.getPointAtLength(0).matrixTransform(matrix)
      const b = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix)
      return (
        rows.some((r) => Math.abs(r.right - a.x) < 1 && Math.abs(r.y + r.height / 2 - a.y) < 1) &&
        rows.some((r) => Math.abs(r.left - b.x) < 5 && Math.abs(r.y + r.height / 2 - b.y) < 1)
      )
    })
  })
  expect(alignment).toBe(true)
  await button('适应画布').click()
  await details.getByRole('button', { name: 'sales.total' }).click()
  await expect(button('字段 sales.total')).toHaveAttribute('aria-pressed', 'true')
  await expect(details.locator('tr.highlight')).toContainText('paid_orders.amount')
  await button('清除高亮').click()
  await expect(canvas.locator('.field-row.linked')).toHaveCount(0)
  await button('关闭连线动画').click()
  await button('表级血缘').click()
  await expect(wires).toHaveCount(3)
  await expect(button('sales')).toHaveAttribute('aria-pressed', 'true')
  await expect(canvas.locator('.field-row')).toHaveCount(0)
  await expect(wires.locator('.flow')).toHaveCount(0)
  expect(await editor.innerText()).toBe(sql)
})

test('字段视图随补充和重新分析同步更新，表级视图上游不生成虚假字段连线', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  await openLineage(page, traceSql, true)
  const { area, button, editor, details } = lineage(page)
  await button('字段血缘').click()
  await button('补充元数据').click()
  await expect(button('字段 main.orders.amount')).toBeVisible()
  await expect(area.locator('.wire.database')).toHaveCount(0)
  await expect(area.locator('.wire')).toHaveCount(4)
  await button('字段 main.orders.amount').click()
  await button('展开详情').click()
  await expect(details.locator('tr.highlight')).toContainText('amount')
  await button('收起详情').click()
  await button('仅看静态').click()
  await expect(button('字段 main.orders.amount')).toHaveCount(0)
  await expect(button('清除高亮')).toHaveCount(0)
  await replaceSql(editor, 'SELECT o.* FROM orders o')
  await button('静态分析').click()
  await expect(button('字段 查询结果.*')).toContainText('未展开')
  await expect(area.locator('.wire')).toHaveCount(0)
  await button('补充元数据').click()
  await expect(area.locator('.wire.database')).toHaveCount(8)
  await button('字段 查询结果.amount').click()
  await button('展开详情').click()
  await expect(details.locator('tr.highlight')).toContainText('orders.amount')
  await button('收起详情').click()
  await button('仅看静态').click()
  await expect(area.locator('.wire')).toHaveCount(0)
  await expect(button('字段 查询结果.amount')).toHaveCount(0)
})

test('从长列表的字段详情跳转到画布外的来源时定位到对应行', async ({ page }) => {
  await openLineage(page, '')
  const { editor, button, details } = lineage(page)
  await button('字段血缘').click()
  const columns = Array.from({ length: 26 }, (_, i) => `col_${i} AS result_${i}`)
  await replaceSql(editor, 'SELECT ' + columns.join(', ') + ' FROM records')
  await button('静态分析').click()
  await button('字段 查询结果.result_25').click()
  const source = details.getByRole('button', { name: 'records.col_25' })
  await expect(source).toBeInViewport({ ratio: 1 })
  await button('实际大小').click()
  const target = button('字段 records.col_25')
  await expect(target).not.toBeInViewport()
  await source.click()
  await expect(target).toHaveAttribute('aria-pressed', 'true')
  await expect(target).toBeInViewport({ ratio: 1 })
  await expect(details.locator('tr.highlight')).toContainText('col_25')
})

test('血缘编辑器默认留空，重新分析可查看字段表达式，语法错误清除旧图', async ({ page }) => {
  await openLineage(page, '')
  const { area, button, editor, details } = lineage(page)
  await expect(editor.locator('.cm-placeholder')).toBeVisible()
  await expect(button('静态分析')).toBeDisabled()
  await expect(area.getByLabel('血缘画布')).toHaveCount(0)
  await replaceSql(editor, traceSql)
  await button('静态分析').click()
  for (const name of ['paid_orders', 'customers', 'sales', '查询结果'])
    await expect(button(name)).toBeVisible()
  await expect(button('sales')).toContainText('CTE')
  await button('查询结果').click()
  await expect(details).toContainText('customers.city')
  await expect(details).toContainText('sales.total')
  await button('sales').click()
  await expect(details).toContainText('paid_orders.amount')

  await replaceSql(editor, 'SELECT price * 2 AS doubled FROM products')
  await button('静态分析').click()
  await button('products').click()
  await expect(details.getByText('products', { exact: true })).toBeVisible()
  await button('查询结果').click()
  await expect(details.getByRole('row').filter({ hasText: 'doubled' })).toContainText(/price[`"]?\s*\*\s*2/)

  await replaceSql(editor, 'SELECT * FROM')
  await button('静态分析').click()
  await expect(area.getByRole('alert')).toBeVisible()
  await expect(button('products')).toHaveCount(0)
  await expect(button('查询结果')).toHaveCount(0)
})

test('数据库补充默认收起，手动展开后记住选择，收起仍可补充和刷新', async ({ page }) => {
  await openLineage(page, traceSql, true)
  const { area, button } = lineage(page)
  const toggle = button('数据库补充')
  const config = area.getByLabel('解析视图定义')
  const editor = area.locator('.lineage-editor')
  const height = (await editor.boundingBox())!.height
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toContainText('main')
  await expect(config).toBeHidden()
  await toggle.press('Enter')
  await expect(config).toBeVisible()
  await expect(button('管理连接')).toBeVisible()
  expect((await editor.boundingBox())!.height).toBeLessThan(height)

  await page.reload()
  await page.locator('.tree-row.root').click()
  await page.locator('.root .online').waitFor()
  await moduleButton(page, '血缘分析').click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(config).toBeVisible()
  await toggle.press('Space')
  await expect(config).toBeHidden()
  expect((await editor.boundingBox())!.height).toBe(height)
  await replaceSql(area.getByLabel('血缘 SQL'), 'SELECT * FROM orders')
  await button('静态分析').click()
  await button('补充元数据').click()
  await expect(toggle).toContainText('已匹配 1 个对象')
  await button('刷新元数据').click()
  await expect(toggle).toContainText('已匹配 1 个对象')
  await expect(config).toBeHidden()
  expect((await editor.boundingBox())!.height).toBe(height)
})

test('收起时可停止补充，全部失败自动展开，重试成功恢复手动选择', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  let reads = 0
  await connectTestSession(page, async (request) => {
    if (request.action === 'objects') return []
    if (request.action !== 'lineageMetadata') throw Error(request.action)
    reads++
    if (reads === 1) await pending
    else if (reads === 2) throw Error('无权读取字段')
    return { kind: 'table', columns: [{ name: 'id', ty: 'int' }], dependencies: [] }
  })
  await moduleButton(page, '血缘分析').click()
  const { area, button, editor } = lineage(page)
  const toggle = button('数据库补充')
  await replaceSql(editor, 'SELECT * FROM orders')
  await editor.press('Meta+Enter')
  await button('补充元数据').click()
  await expect.poll(() => reads).toBe(1)
  await button('停止补充').click()
  finish()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await button('补充元数据').click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(area.getByRole('alert')).toHaveText('无权读取字段')
  await button('刷新元数据').click()
  await expect(toggle).toContainText('已匹配 1 个对象')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(area.getByRole('alert')).toHaveCount(0)
})

test('连接后按需补充视图上游，切换显示可恢复，修改 SQL 后清除补充', async ({ page }) => {
  await openLineage(page, traceSql, true)
  const { button, editor, details } = lineage(page)
  const orders = button(/^(?:main\.)?orders$/)
  await expect(button('paid_orders')).toBeVisible()
  await expect(page.getByLabel('图谱连接')).toHaveValue('test-mysql')
  await expect(page.getByLabel('图谱数据库')).toHaveValue('main')
  await expect(button('补充元数据')).toBeEnabled()
  await expect(orders).toHaveCount(0)
  await button('补充元数据').click()
  await expect(orders).toBeVisible()
  await button('paid_orders').click()
  await expect(details).toContainText('main.orders')
  await button('仅看静态').click()
  await expect(button('paid_orders')).toBeVisible()
  await expect(orders).toHaveCount(0)
  await button('显示补充').click()
  await expect(orders).toBeVisible()

  await replaceSql(editor, 'SELECT id FROM paid_orders')
  await expect(orders).toHaveCount(0)
  await expect(button('显示补充')).toHaveCount(0)
  await button('静态分析').click()
  await expect(button('paid_orders')).toBeVisible()
  await expect(orders).toHaveCount(0)
  await moduleButton(page, '数据库连接').click()
  await expect(page.getByRole('region', { name: '工作区概览' })).toBeVisible()
})

test('从查询分析选区，返回时保留原标签和未执行的完整 SQL', async ({ page }) => {
  await page.goto('/')
  await moduleButton(page, '血缘分析').click()
  await expect(page.getByRole('tablist', { name: '血缘分析方式' })).toHaveCount(0)
  await moduleButton(page, '数据库连接').click()
  await page.locator('.toolbar').getByText('新建查询').click()
  const query = page.getByLabel('SQL 编辑器')
  const selected = 'SELECT sku FROM stock_items'
  const first = 'SELECT id FROM suppliers;'
  await replaceSql(query, first)
  await query.press('Enter')
  await page.keyboard.insertText(selected)
  await query.press('Meta+Shift+ArrowLeft')
  const title = await page.locator('.tab.active .name').innerText()
  await page.getByRole('button', { name: '分析血缘' }).click()
  await expect(page.getByLabel('SQL 来源')).toBeVisible()
  const { editor, button } = lineage(page)
  await expect(editor).toHaveText(selected)
  await expect(button('stock_items')).toBeVisible()
  await expect(button('suppliers')).toHaveCount(0)
  await moduleButton(page, '数据库连接').click()
  await expect(page.locator('.tab .name')).toHaveText([title])
  await expect(page.locator('.tab.active .dirty')).toBeVisible()
  await expect(query.locator('.cm-line')).toHaveText([first, selected])
  await expect(page.locator('.results, .query-error')).toHaveCount(0)
})

test('复用在线 PostgreSQL 连接，仅请求元数据，读取失败仍保留静态血缘', async ({ page }) => {
  const actions: string[] = []
  const comment = '交易单号\n<em>保留原值</em> ' + 'A'.repeat(140)
  await page.exposeFunction('mockInvoke', (command: string, args: Record<string, any>) => {
    if (command.startsWith('plugin:')) return
    const action = command === 'run' ? args.request.action : command
    actions.push(action)
    if (action === 'connect') return
    if (action === 'databases') return [['shop']]
    if (action === 'schemas') return [['public'], ['reports']]
    if (action !== 'lineageMetadata' || args.id !== 'pg' || args.database !== 'shop')
      throw Error('请求异常')
    const { schema, name } = args.request.table
    if (schema !== 'reports' || 'sql' in args.request) throw Error('元数据参数异常')
    if (name === 'restricted') throw Error('无权读取元数据')
    const view = name === 'daily_sales'
    return {
      kind: view ? 'view' : 'table',
      comment: view ? '每日销售\n按下单时间统计' : '  ',
      columns: [{ name: 'id', ty: 'bigint', comment: view ? comment : '  ' }],
      dependencies: view ? [{ schema, name: 'sales_log' }] : [],
    }
  })
  await page.addInitScript(() => {
    const pg = {
      id: 'pg',
      name: '报表库',
      kind: 'postgres',
      host: 'db.test',
      port: 5432,
      user: 'reader',
      database: 'shop',
      remember: true,
      tls: true,
      color: '',
    }
    localStorage.setItem('helios.profiles', JSON.stringify([pg, { ...pg, id: 'other', name: '未连接库' }]))
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        invoke: (window as any).mockInvoke,
      },
    })
  })
  await page.goto('/')
  await page.locator('.quick').getByText('报表库').click()
  await page.getByLabel('选择模式').selectOption('reports')
  // 连接和加载模式已结束，编辑及静态分析都不应触发桌面请求。
  const before = actions.length
  const sql = 'SELECT r.id FROM daily_sales d JOIN restricted r ON r.id = d.id'
  await replaceSql(page.getByLabel('SQL 编辑器'), sql)
  await page.getByRole('button', { name: '分析血缘' }).click()
  const { area, button, details } = lineage(page)
  await expect(button('daily_sales')).toBeVisible()
  await button('数据库补充').click()
  const connection = page.getByLabel('图谱连接')
  await expect(connection).toHaveValue('pg')
  await expect(connection.locator('option[value="other"]')).toHaveCount(0)
  await expect(page.getByLabel('图谱数据库')).toHaveValue('shop')
  await expect(area.getByLabel('默认模式')).toHaveValue('reports')
  expect(actions).toHaveLength(before)
  await button('数据库补充').click()
  await button('补充元数据').click()
  await expect(button('reports.sales_log')).toBeVisible()
  await expect(button('数据库补充')).toContainText('已匹配 2 · 未匹配 1')
  const after = actions.length
  await button('备注').click()
  await expect(button('reports.sales_log')).toContainText('sales_log')
  await button('daily_sales').click()
  await expect(details).toContainText('按下单时间统计')
  const cell = details.getByRole('table', { name: '数据库字段' }).locator('td.comment')
  expect(await cell.textContent()).toBe(comment)
  await expect(cell).toHaveCSS('white-space', 'pre-wrap')
  await expect(details.locator('em')).toHaveCount(0)
  await button('字段血缘').click()
  const id = button('字段 daily_sales.id')
  expect(await id.getAttribute('title')).toContain(comment)
  await expect(button('字段 reports.sales_log.id').locator('code')).toHaveText('id')
  await button('名称').click()
  await button('名称+备注').click()
  expect(actions).toHaveLength(after)
  await button('restricted').click()
  await expect(details).toContainText('无权读取元数据')
  await button('查询结果').click()
  await expect(details).toContainText('restricted.id')
  expect([...new Set(actions.slice(before))]).toEqual(['lineageMetadata'])
})

test('通配符和多表未限定列单独展示补充来源，断开后仅保留 SQL 静态结果', async ({ page }) => {
  await openLineage(page, '', true)
  const { area, button, editor, details } = lineage(page)
  await replaceSql(editor, 'SELECT o.*, city, id FROM orders o JOIN customers c ON o.customer_id = c.id')
  await editor.press('Meta+Enter')
  await expect(details).toContainText('orders.*')
  await expect(details).toContainText('city · 来源待定')
  await expect(details).not.toContainText('created_at')
  await button('补充元数据').click()
  await expect(details).toContainText('created_at')
  await expect(details).toContainText('仅匹配 customers.city')
  await expect(details).toContainText('多个对象含此字段')
  await button('仅看静态').click()
  await expect(details).not.toContainText('created_at')
  await button('显示补充').click()
  await expect(area.getByText('数据库补充 · 源字段')).toBeVisible()
  await moduleButton(page, '数据库连接').click()
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.getByText('断开连接', { exact: true }).click()
  await expect(page.locator('.tree .online')).toHaveCount(0)
  await moduleButton(page, '血缘分析').click()
  await expect(details).toContainText('city · 来源待定')
  await expect(details).not.toContainText('created_at')
  await expect(button('显示补充')).toHaveCount(0)
  await expect(button('管理连接')).toBeVisible()
  await expect(area.getByText('未连接', { exact: true })).toBeVisible()
  await expect(button('数据库补充')).toHaveCount(0)
})

test('切换目标库后迟到的 MySQL 元数据不能覆盖现有血缘图', async ({ page }) => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const requests: string[] = []
  await page.exposeFunction('mockInvoke', async (command: string, args: Record<string, any>) => {
    if (command.startsWith('plugin:') || command === 'connect') return
    if (command !== 'run') throw Error('未预期调用 ' + command)
    if (args.request.action === 'databases') return [['shop'], ['archive']]
    if (args.request.action === 'objects') return []
    requests.push(args.request.action)
    if (args.request.action !== 'lineageMetadata' || args.database !== args.request.table.schema)
      throw Error('应仅查所选库元数据')
    if (args.database === 'shop') await pending
    return {
      kind: 'table',
      comment: args.database + ' 表备注',
      columns: [{ name: args.database + '_only', ty: 'int', comment: args.database + ' 备注' }],
      dependencies: [],
    }
  })
  await page.addInitScript(() => {
    localStorage.setItem(
      'helios.profiles',
      JSON.stringify([
        {
          id: 'm',
          name: '本地模拟',
          kind: 'mysql',
          host: 'test',
          user: 'reader',
          database: 'shop',
          port: 3306,
          remember: true,
          tls: true,
        },
      ]),
    )
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        invoke: (window as any).mockInvoke,
      },
    })
  })
  await page.goto('/')
  await page.locator('.quick .entry').click()
  await page.getByLabel('SQL 编辑器').waitFor()
  await moduleButton(page, '血缘分析').click()
  const { area, button, editor, details } = lineage(page)
  await replaceSql(editor, 'SELECT * FROM items')
  await button('静态分析').click()
  await button('补充元数据').click()
  await expect.poll(() => requests.length).toBe(1)
  await button('数据库补充').click()
  await page.getByLabel('图谱数据库').selectOption('archive')
  await button('补充元数据').click()
  await expect(details).toContainText('archive_only')
  await expect(details).toContainText('archive 备注')
  finish()
  await button('items').click()
  await expect(details).toContainText('archive_only')
  await expect(area).not.toContainText('shop_only')
  await expect(area).not.toContainText('shop 备注')
  await expect(button('items')).toContainText('archive 表备注')
  expect(requests).toEqual(['lineageMetadata', 'lineageMetadata'])
})

test('补充后切换图谱标签，字段备注区分直接投影与计算，切回静态不残留', async ({ page }) => {
  await openLineage(page, '', true)
  const { area, button, details, editor } = lineage(page)
  const labels = area.getByRole('group', { name: '图谱标签' })
  await replaceSql(
    editor,
    'SELECT customer_id AS buyer, SUM(amount) AS total FROM orders GROUP BY customer_id',
  )
  await button('静态分析').click()
  await expect(labels).toHaveCount(0)
  await button('补充元数据').click()
  await expect(button('名称+备注')).toHaveAttribute('aria-pressed', 'true')
  const table = button('orders')
  await expect(table).toContainText('订单明细')
  await expect(table).toContainText('orders')
  await table.click()
  await expect(details).toContainText('表备注')
  await expect(details.getByRole('columnheader', { name: '字段备注' })).toBeVisible()
  await button('字段血缘').click()
  const id = button('字段 orders.id')
  await expect(id).toHaveAttribute('title', /orders\.id.*integer.*主键.*订单编号/s)
  const source = button('字段 orders.customer_id')
  const alias = button('字段 查询结果.buyer')
  const total = button('字段 查询结果.total')
  await source.click()
  await button('下游 orders.customer_id').click()
  await expect(alias).toHaveAttribute('title', /orders\.customer_id.*客户编号/s)
  await expect(details.locator('tr.highlight')).toContainText('沿用源字段备注')
  const amount = details.getByRole('row').filter({ hasText: 'total' })
  await expect(amount).not.toContainText('沿用源字段备注')
  await expect(amount).toContainText('来源备注')
  await expect(amount).toContainText('订单金额')
  await expect(total).toHaveAttribute('title', /来源备注.*orders\.amount.*订单金额/)
  const before = await alias.boundingBox()
  await button('备注').click()
  await expect(table).not.toContainText('orders')
  await expect(alias).toHaveText('客户编号')
  await expect(total).toHaveText('total')
  await expect(button('字段 orders.note')).toContainText('note')
  await button('名称').click()
  await expect(alias).toHaveText('buyer')
  await expect(table).not.toContainText('订单明细')
  await expect(alias).toHaveAttribute('aria-pressed', 'true')
  expect(await alias.boundingBox()).toEqual(before)
  await button('后退').click()
  await expect(source).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 880, height: 560 })
  await area.getByRole('combobox', { name: '图谱标签' }).selectOption('both')
  await expect(alias).toContainText('客户编号')
  expect(await area.locator('.graph-head').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await button('仅看静态').click()
  await expect(area).not.toContainText('订单金额')
  await expect(alias).toHaveText('buyer')
  await expect(alias).not.toHaveAttribute('title', /客户编号/)
  await expect(details.getByRole('columnheader', { name: '字段备注' })).toHaveCount(0)
})

test('首次导入只分析所选文件，清空后图谱与 SQL 同步清除', async ({ page }) => {
  await openLineage(page, '')
  const { editor, button, area } = lineage(page)
  const pick = page.waitForEvent('filechooser')
  await button('导入 SQL').click()
  await (
    await pick
  ).setFiles({
    name: 'input.sql',
    mimeType: 'text/plain',
    buffer: Buffer.from('SELECT id FROM input_table'),
  })
  await expect(editor).toHaveText('-- 文件 input.sql SELECT id FROM input_table', { useInnerText: true })
  await expect(button('input_table')).toBeVisible()
  await expect(area.locator('.card')).toHaveCount(2)
  await button('清空 SQL').click()
  await expect(editor.locator('.cm-placeholder')).toBeVisible()
  await expect(button('静态分析')).toBeDisabled()
  await expect(area.getByLabel('血缘画布')).toHaveCount(0)
})
