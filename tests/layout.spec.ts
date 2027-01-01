import { openWorkspace } from './grid-session'
import { test, expect, type Locator, type Page } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})
test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((e) => e.message)).toEqual([])
})

function layout(page: Page) {
  const nav = page.getByRole('navigation', { name: '主模块' })
  return {
    nav,
    database: nav.getByRole('button', { name: '数据库连接', exact: true }),
    connections: page.locator('#connections.side'),
    workspace: page.locator('.workspace'),
    right: page.locator('.side.right'),
  }
}

async function box(locator: Locator) {
  // Measure all panels in the same settled layout, including a resizing neighbor.
  await locator
    .page()
    .locator('main')
    .evaluate(async (main) => {
      const transitions = main.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition)
      await Promise.allSettled(transitions.map((a) => a.finished))
    })
  await expect(locator).toBeInViewport({ ratio: 1 })
  return (await locator.boundingBox())!
}

async function expectGaps(...panels: Locator[]) {
  let edge: number | undefined
  for (const panel of panels) {
    const { x, width } = await box(panel)
    if (edge !== undefined) expect(x, panel.toString()).toBeGreaterThan(edge)
    edge = x + width
  }
}

test('数据库顶栏只保留三个文字操作，查询页仍可打开 SQL 文件', async ({ page }) => {
  const toolbar = page.getByRole('banner')
  await expect(toolbar.locator('.create-action')).toHaveText(['新建连接', '新建查询', '数据传输'])
  await toolbar.getByRole('button', { name: '新建查询' }).click()
  await expect(page.locator('.query').getByTitle('打开 SQL 文件')).toBeVisible()
})

test('顶栏与模块栏之间没有分割线，连接面板和工作区等距排列', async ({ page }) => {
  const { nav, connections, workspace } = layout(page)
  const toolbar = page.getByRole('banner')
  await expect(toolbar).toHaveCSS('border-bottom-width', '0px')
  const header = await box(toolbar)
  const rail = await box(nav)
  const left = await box(connections.locator('aside'))
  const detail = await box(workspace)
  const handle = await box(connections.getByRole('separator'))
  const gap = detail.x - (left.x + left.width)
  expect(gap).toBeGreaterThan(0)
  expect(left.x - (rail.x + rail.width)).toBe(gap)
  expect(left.y - (header.y + header.height)).toBe(gap)
  expect(detail.y).toBe(left.y)
  expect(detail.height).toBe(left.height)
  expect(handle.x).toBe(left.x + left.width)
  expect(handle.width).toBe(gap)
})

test('血缘 SQL 和连接栏的收起按钮相对面板右上角对齐', async ({ page }) => {
  const { nav, connections } = layout(page)
  async function placement(panel: Locator, title: string) {
    const side = await box(panel)
    const button = panel.getByTitle(title)
    const { x, y, width, height } = await box(button)
    const icon = button.locator('svg')
    await expect(icon).toHaveClass(/lucide-chevrons-left/)
    const { width: iconWidth, height: iconHeight } = await box(icon)
    return { top: y - side.y, right: side.x + side.width - x - width, width, height, iconWidth, iconHeight }
  }
  const expected = await placement(connections, '收起连接栏')
  await nav.getByRole('button', { name: '血缘分析' }).click()
  const input = page.locator('#lineage-input')
  expect(await placement(input, '收起 SQL 面板')).toEqual(expected)
  await drag(input, -100)
  await input.getByTitle('收起 SQL 面板').click()
  await page.getByTitle('展开 SQL 面板').click()
  expect(await placement(input, '收起 SQL 面板')).toEqual(expected)
})

test('桌面顶栏全屏时靠左，退出全屏后为窗口按钮留出空间', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: (callback: unknown) => callback,
        invoke: async (command: string, args: { event: string; handler: (e: unknown) => void }) => {
          if (command === 'plugin:window|is_fullscreen') return innerWidth === 1600
          if (command === 'plugin:window|is_maximized') return innerWidth === 1500
          if (command === 'plugin:event|listen' && args.event === 'tauri://resize')
            window.addEventListener('resize', () =>
              args.handler({ payload: { width: innerWidth, height: innerHeight } }),
            )
        },
      },
    })
  })
  await page.reload()
  const toolbar = page.getByRole('banner')
  const create = toolbar.getByRole('button', { name: '新建连接' })
  const left = (item: Locator) => item.evaluate((el) => el.getBoundingClientRect().left)
  const normal = await left(create)
  const { nav } = layout(page)
  const edge = await left(nav)
  await page.setViewportSize({ width: 1500, height: 900 })
  await expect.poll(() => left(create)).toBeLessThan(normal)
  expect(await left(create)).toBeGreaterThanOrEqual(74)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect.poll(() => left(create)).toBe(edge)
  await page.reload()
  await expect.poll(() => left(create)).toBe(edge)
  await nav.getByRole('button', { name: '血缘分析' }).click()
  expect(await left(toolbar.getByText('血缘分析'))).toBe(edge)
  await page.setViewportSize({ width: 1312, height: 784 })
  await expect.poll(() => left(toolbar.getByText('血缘分析'))).toBe(normal)
})

test('主模块栏只有一个血缘分析入口，保留提示并禁用监控', async ({ page }) => {
  const { nav, connections, workspace } = layout(page)
  await expectGaps(nav, connections, workspace)
  const rail = await box(nav)
  const names = ['数据库连接', '血缘分析', '监控']
  expect(rail.width).toBe(42)
  await expect(nav.getByRole('button')).toHaveCount(names.length)
  let bottom = rail.y
  for (const name of names) {
    const item = nav.getByRole('button', { name, exact: true })
    await expect(item.locator('svg')).toBeVisible()
    await expect(item).toHaveText('')
    await expect(item).toHaveAttribute('title', new RegExp(name))
    if (name === '监控') {
      await expect(item).toBeDisabled()
      await expect(item).toHaveAttribute('title', /规划中/)
    } else await expect(item).toBeEnabled()
    const { y, height } = await box(item)
    expect(y).toBeGreaterThanOrEqual(bottom)
    bottom = y + height
  }
})

test('概览和标签页都保留展开连接栏的入口', async ({ page }) => {
  const { connections, workspace, database } = layout(page)
  const expand = workspace.getByRole('button', { name: '展开连接栏', exact: true })
  await connections.getByTitle('收起连接栏').click()
  await expect(connections).toBeHidden()
  await expect(expand).toBeInViewport()
  await expect(expand.locator('svg')).toBeVisible()
  await expect(expand).toHaveText('')
  await expect(expand).not.toHaveAttribute('title')
  await expect(workspace.getByTitle('打开的标签页')).toBeHidden()
  await page.getByRole('banner').getByText('新建查询').click()
  await expect(workspace.locator('.tab.active')).toBeVisible()
  await expand.click()
  await expect(connections).toBeVisible()
  await expect(database).toHaveAttribute('aria-expanded', 'true')
  await expect(expand).toBeHidden()
  await expect(workspace.locator('.tab.active')).toBeVisible()
})

test('小窗口中模块按钮与 ⌘B 同步切换连接栏，保留对象筛选和标签', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const { nav, database, connections, workspace, right } = layout(page)
  await openWorkspace(page)
  const tree = connections.locator('.sidebar .tree')
  const codes = tree.getByText('codes', { exact: true })
  await codes.click()
  await expect(workspace.locator('.tab.active')).toContainText('codes')
  const tabs = workspace.locator('.tab .name')
  const names = await tabs.allTextContents()
  const search = connections.getByLabel('搜索连接与对象')
  await search.fill('records')
  await expect(codes).toBeHidden()
  await expectGaps(nav, connections, workspace, right)

  await database.click()
  await expect(database).toHaveAttribute('aria-expanded', 'false')
  await expect(connections).toBeHidden()
  await expectGaps(nav, workspace, right)
  await page.keyboard.press('Meta+b')
  await expect(database).toHaveAttribute('aria-expanded', 'true')
  await expect(search).toBeInViewport()
  await expect(search).toHaveValue('records')
  await expect(tree.getByText('records', { exact: true })).toBeVisible()
  await expect(codes).toBeHidden()
  await expect(tabs).toHaveText(names)
  await expect(workspace.locator('.tab.active')).toContainText('codes')
  await search.press('Meta+b')
  await expect(database).toBeFocused()
  await database.press('Enter')
  await expect(search).toHaveValue('records')
  await right.getByTitle('关闭侧栏').click()
  await expect(right).toBeHidden()
  await expectGaps(nav, connections, workspace)
})

test('小窗口打开两侧面板时，整行操作和提交、回滚都可见', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  await openWorkspace(page)
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  await grid.getByRole('button', { name: '新增行' }).click()
  for (const name of ['复制整行', '粘贴整行', '提交 1', '回滚']) {
    await box(grid.getByRole('button', { name }))
  }
})

async function drag(panel: Locator, dx: number) {
  const { x, y, width, height } = await box(panel.getByRole('separator'))
  const mouse = panel.page().mouse
  await mouse.move(x + width / 2, y + height / 2)
  await mouse.down()
  await mouse.move(x + width / 2 + dx, y + height / 2, { steps: 5 })
  await mouse.up()
}

test('DDL 面板单独记住宽度，窄窗口下仍可对照表格查看定义', async ({ page }) => {
  await openWorkspace(page)
  const { nav, connections, workspace, right } = layout(page)
  const libraryWidth = (await box(right)).width
  const showDdl = async () => {
    await connections.getByText('records', { exact: true }).click({ button: 'right' })
    await page.getByText('查看 DDL', { exact: true }).click()
    await expect(right.getByLabel('DDL 内容')).toContainText('CREATE TABLE records')
  }
  await showDdl()
  // SidePanel starts a drag from offsetWidth, rounded to whole CSS pixels.
  const ddlWidth = Math.round((await box(right)).width)
  await drag(right, 40)
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  expect((await box(right)).width).toBe(libraryWidth)
  await showDdl()
  expect((await box(right)).width).toBe(ddlWidth - 40)
  await page.setViewportSize({ width: 880, height: 560 })
  await workspace.getByRole('tab').first().click()
  await expectGaps(nav, connections, workspace, right)
  await box(workspace.getByRole('button', { name: '新增行' }))
  await box(right.getByTitle('关闭侧栏'))
  await expect(right.getByLabel('DDL 内容')).toBeInViewport()
})

test('桌面下可拖宽两侧面板，收起重开后保留宽度和间隔', async ({ page }) => {
  const { nav, database, connections, workspace, right } = layout(page)
  const toolbar = page.locator('.toolbar')
  await toolbar.getByTitle('SQL 库 (⌘⇧L)').click()
  await expect(right.getByText('SQL 库', { exact: true })).toBeVisible()
  const leftWidth = (await box(connections)).width
  const rightWidth = (await box(right)).width
  await drag(connections, 40)
  await drag(right, -40)
  await expectGaps(nav, connections, workspace, right)

  await connections.getByTitle('收起连接栏').click()
  await right.getByTitle('关闭侧栏').click()
  await expect(connections).toBeHidden()
  await expect(right).toBeHidden()
  await expectGaps(nav, workspace)
  await database.click()
  await toolbar.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(right.getByText('执行历史', { exact: true })).toBeVisible()
  await expectGaps(nav, connections, workspace, right)
  expect((await box(connections)).width).toBe(leftWidth + 40)
  expect((await box(right)).width).toBe(rightWidth + 40)
})

test('小窗口中拖动或按方向键调整一侧时，另一侧保持原宽', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const { nav, connections, workspace, right } = layout(page)
  await page.locator('.toolbar').getByTitle('SQL 库 (⌘⇧L)').click()
  const leftWidth = (await box(connections)).width
  const rightWidth = (await box(right)).width
  await drag(right, 6)
  expect((await box(right)).width).toBe(rightWidth - 6)
  expect((await box(connections)).width).toBe(leftWidth)

  const handle = connections.getByRole('separator', { name: '连接面板宽度' })
  await handle.press('ArrowLeft')
  expect((await box(connections)).width).toBeLessThan(leftWidth)
  expect((await box(right)).width).toBe(rightWidth - 6)
  await handle.press('ArrowRight')
  await right.getByRole('separator').press('ArrowLeft')
  expect((await box(connections)).width).toBe(leftWidth)
  expect((await box(right)).width).toBe(rightWidth)
  await expectGaps(nav, connections, workspace, right)
})
