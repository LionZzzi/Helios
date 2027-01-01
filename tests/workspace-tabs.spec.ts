import { expect, test, type Page } from '@playwright/test'
import { openWorkspace } from './grid-session'
import { connectTestSession } from './session'

function tabs(page: Page) {
  const items = page.getByRole('tab')
  const menu = page.getByRole('menu', { name: '标签页操作' })
  return {
    items,
    menu,
    open: (index: number) => items.nth(index).click({ button: 'right' }),
    action: (name: string) => menu.getByRole('menuitem', { name, exact: true }),
    create: page.getByRole('banner').getByText('新建查询'),
    editor: page.locator('.query:visible .cm-content'),
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    })
  })
})
test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

test('活动页签和工作区连成同一块底色，切换后只有当前页有关闭按钮', async ({ page }) => {
  await page.goto('/')
  const { create, items } = tabs(page)
  for (let i = 0; i < 3; i++) await create.click()
  const panel = page.locator('.workspace-panel')
  const current = page.getByRole('tab', { selected: true })
  const close = page.getByTitle('关闭标签', { exact: true })
  for (const index of [1, 0]) {
    await items.nth(index).press('Enter')
    await expect(current).toHaveText('查询 ' + (index + 1))
    await expect(close).toHaveCount(1)
    await expect(current.getByTitle('关闭标签')).toBeVisible()
    const color = await panel.evaluate((el) => getComputedStyle(el).backgroundColor)
    await expect(current).toHaveCSS('background-color', color)
    await expect(current).toHaveCSS('box-shadow', 'none')
    await expect(page.getByRole('tablist')).toHaveCSS('border-bottom-width', '0px')
    const tab = (await current.boundingBox())!
    expect(tab.y + tab.height).toBe((await panel.boundingBox())!.y)
    if (index === 1) await page.getByTitle('切换到深色').click()
  }
  await close.click()
  await expect(items).toHaveText(['查询 2', '查询 3'])
})

test('缩窄工作区或改成长标题时，选中页签两侧的圆角和关闭按钮仍可见', async ({ page }) => {
  await page.goto('/')
  const { create, items, open, action } = tabs(page)
  for (let i = 0; i < 7; i++) await create.click()
  const current = page.getByRole('tab', { selected: true })
  const visible = async () => {
    await expect
      .poll(() =>
        current.evaluate((el) => {
          const strip = el.parentElement!.getBoundingClientRect()
          const tab = el.getBoundingClientRect()
          const side = parseFloat(getComputedStyle(el, '::before').width)
          return Math.min(tab.left - strip.left, strip.right - tab.right) >= side - 1
        }),
      )
      .toBe(true)
    await expect(current.getByTitle('关闭标签')).toBeInViewport({ ratio: 1 })
  }
  await page.setViewportSize({ width: 880, height: 560 })
  await page.getByTitle('SQL 库 (⌘⇧L)').click()
  await visible()
  for (const index of [5, 6]) {
    await open(index)
    await action('重命名标签页').click()
    const name = page.getByLabel('标签页名称')
    await name.fill('销售数据汇总与订单分布明细查询'.repeat(3) + index)
    await name.press('Enter')
    await expect(items.last()).toHaveAttribute('aria-selected', 'true')
    await visible()
  }
  await page.getByTitle('打开的标签页').click()
  await page.locator('.tabs-menu button').first().click()
  await expect(items.first()).toHaveAttribute('aria-selected', 'true')
  await visible()
})

test('以右键点击的标签为准关闭左侧、右侧、其他和全部，保留仍然打开的活动页', async ({ page }) => {
  await page.goto('/')
  const { create, items, open, action } = tabs(page)
  for (let i = 0; i < 6; i++) await create.click()
  await open(0)
  await expect(action('关闭左侧标签页')).toBeDisabled()
  await expect(items.last()).toHaveAttribute('aria-selected', 'true')
  await action('关闭标签页').click()
  await open(1)
  await action('关闭左侧标签页').click()
  await expect(items).toHaveText(['查询 3', '查询 4', '查询 5', '查询 6'])
  await expect(items.last()).toHaveAttribute('aria-selected', 'true')
  await open(2)
  await action('关闭右侧标签页').click()
  await expect(items).toHaveText(['查询 3', '查询 4', '查询 5'])
  await expect(items.last()).toHaveAttribute('aria-selected', 'true')
  await open(1)
  await action('关闭其他标签页').click()
  await expect(items).toHaveText(['查询 4'])
  await open(0)
  for (const name of ['关闭其他标签页', '关闭左侧标签页', '关闭右侧标签页', '复制 SQL'])
    await expect(action(name)).toBeDisabled()
  await action('关闭全部标签页').click()
  await expect(page.getByRole('region', { name: '工作区概览' })).toBeVisible()
  await page.reload()
  await expect(items).toHaveCount(0)
})

test('后台查询可改名、复制 SQL 和标签页，新查询使用右键目标的库和模式', async ({ page }) => {
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return [['sales'], ['public']]
      if (r.action === 'objects') return []
      throw Error(r.action)
    },
    'postgres',
  )
  const { create, items, open, action, editor } = tabs(page)
  await create.click()
  await page.getByLabel('选择模式').selectOption('sales')
  await editor.click()
  await page.keyboard.insertText('SELECT 42')
  await create.click()
  await page.locator('.query:visible').getByLabel('选择模式').selectOption('public')
  await open(0)
  await action('重命名标签页').click()
  const name = page.getByLabel('标签页名称')
  await name.fill('  ')
  await expect(page.getByRole('button', { name: '确定' })).toBeDisabled()
  await name.fill('  销售@汇总  ')
  await name.press('Enter')
  await expect(items.first()).toContainText('销售@汇总@main.sales')
  await expect(items.first().locator('.tab-context')).toHaveText('@main.sales')
  await expect(items.last()).toHaveAttribute('aria-selected', 'true')
  await open(0)
  await action('复制 SQL').click()
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe('SELECT 42')
  await open(0)
  await action('新建查询').click()
  await expect(items.last()).toContainText('查询 3@main.sales')
  await expect(editor).toHaveText('')
  await open(0)
  await action('复制标签页').click()
  await expect(items.last()).toContainText('销售@汇总 副本@main.sales')
  await expect(editor).toHaveText('SELECT 42')
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT 43')
  await items.first().click()
  await expect(editor).toHaveText('SELECT 42')
  await page.reload()
  await expect(items.first()).toContainText('销售@汇总@main.sales')
  await items.last().click()
  await expect(editor).toHaveText('SELECT 43')
})

test('表页能复制表名和刷新，存在表格与 SQL 草稿时一次确认，取消保留所有页面', async ({ page }) => {
  await openWorkspace(page)
  const { items, open, action, editor } = tabs(page)
  await open(0)
  await expect(action('复制标签页')).toHaveCount(0)
  await action('复制表名').click()
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe('records')
  await open(0)
  await action('刷新数据').click()
  await expect(items.last()).toHaveAttribute('aria-selected', 'true')
  await items.first().click()
  const grid = page.locator('.grid-view:visible')
  await grid.locator('tbody td:not(.row-index)').first().click({ button: 'right' })
  await expect(page.locator('.cell-menu')).toBeVisible()
  await open(0)
  await expect(page.locator('.cell-menu')).toBeHidden()
  await page.keyboard.press('Escape')
  await grid.getByRole('button', { name: '新增行' }).click()
  await open(0)
  await expect(action('刷新数据')).toBeDisabled()
  await action('关闭全部标签页').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('尚未保存的 SQL')
  await expect(dialog).toContainText('尚未提交的表格变更')
  await dialog.getByText('取消').click()
  await expect(items).toHaveCount(2)
  await expect(grid.getByRole('button', { name: '提交 1' })).toBeVisible()
  await items.last().click()
  await expect(editor).toContainText('SELECT id FROM records')
  await open(0)
  await action('关闭全部标签页').click()
  await dialog.getByText('丢弃并关闭').click()
  await expect(items).toHaveCount(0)
})

test('复制查询不继承事务，取消批量关闭不会回滚，确认后仅回滚原事务', async ({ page }) => {
  const ops: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'transaction') ops.push(r.op)
    if (r.action === 'objects') return []
  })
  const { create, items, open, action } = tabs(page)
  await create.click()
  await page.getByRole('button', { name: '开启手动事务' }).click()
  await expect(items.first().locator('.tx-label')).toBeVisible()
  await open(0)
  await action('复制标签页').click()
  await expect(items.last().locator('.tx-label')).toHaveCount(0)
  await open(1)
  await action('关闭全部标签页').click()
  await page.getByRole('dialog').getByText('取消').click()
  expect(ops).toEqual(['begin'])
  await expect(items).toHaveCount(2)
  await open(1)
  await action('关闭其他标签页').click()
  await page.getByText('回滚并关闭').click()
  await expect(items).toHaveCount(1)
  expect(ops).toEqual(['begin', 'rollback'])
  await expect(items.first()).toContainText('副本')
})

test('窄窗口下从标签列表打开菜单，Esc 只关闭菜单，键盘跳过不可用操作', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  await page.goto('/')
  const { create, items, menu, action } = tabs(page)
  await create.click()
  await page.getByTitle('SQL 库 (⌘⇧L)').click()
  await page.getByTitle('打开的标签页').click()
  const tab = (await items.first().boundingBox())!
  expect((await page.locator('.tabs-menu').boundingBox())!.y).toBeGreaterThanOrEqual(tab.y + tab.height)
  await page.locator('.tabs-menu button').click({ button: 'right' })
  await expect(menu).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.tabs-menu')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(page.locator('.library')).toBeVisible()
  await items.first().press('Shift+F10')
  await expect(action('新建查询')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(action('关闭全部标签页')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(action('关闭标签页')).toBeFocused()
  await page.locator('.toolbar .grow').click()
  await expect(menu).toBeHidden()
})

test('进行中的操作仅阻止包含该标签页的关闭范围', async ({ page }) => {
  let finish: () => void
  const running = new Promise<void>((resolve) => (finish = resolve))
  await connectTestSession(page, async (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'query') {
      await running
      return { sets: [] }
    }
  })
  const { items, create, open, action, editor } = tabs(page)
  await create.click()
  await editor.click()
  await page.keyboard.insertText('SELECT 1')
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByTitle('停止执行')).toBeVisible()
  await create.click()
  await open(1)
  await expect(action('关闭标签页')).toBeEnabled()
  await expect(action('关闭其他标签页')).toBeDisabled()
  await expect(action('关闭全部标签页')).toBeDisabled()
  await action('关闭标签页').click()
  await expect(items).toHaveCount(1)
  await open(0)
  await expect(action('关闭标签页')).toBeDisabled()
  finish!()
  await expect(action('关闭标签页')).toBeEnabled()
})

test('有事务回滚失败时，批量关闭保留所有标签页和草稿', async ({ page }) => {
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'transaction' && r.op === 'rollback') throw Error('模拟回滚失败')
  })
  const { items, create, open, action, editor } = tabs(page)
  await create.click()
  await create.click()
  await editor.click()
  await page.keyboard.insertText('SELECT 123')
  await page.getByRole('button', { name: '开启手动事务' }).click()
  await expect(items.last().locator('.tx-label')).toBeVisible()
  await open(0)
  await action('关闭全部标签页').click()
  await page.getByText('回滚并关闭').click()
  await expect(page.getByRole('status')).toContainText('回滚失败')
  await expect(items).toHaveCount(2)
  await expect(editor).toHaveText('SELECT 123')
  await expect(items.last().locator('.dirty')).toBeVisible()
})
