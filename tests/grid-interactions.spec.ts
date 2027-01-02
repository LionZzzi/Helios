import { connectTestSession } from './session'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { openWorkspace } from './grid-session'

async function openGrid(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    })
  })
  await openWorkspace(page)
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  const row = (n: number) => rows.nth(n - 1).locator('.row-index')
  const cell = (n: number, c: number) =>
    rows
      .nth(n - 1)
      .locator('td')
      .nth(c)
  const header = (name: string) => grid.locator('th').filter({ has: page.getByText(name, { exact: true }) })
  const clipboard = () => page.evaluate(() => sessionStorage.getItem('copied'))
  return { grid, rows, row, cell, header, clipboard }
}

async function drag(page: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!
  const b = (await to.boundingBox())!
  await page.mouse.move(a.x + a.width / 3, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2, { steps: 6 })
  await page.mouse.up()
}

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

test('拖行号选择，追加和移除行段后只复制留下的行', async ({ page }) => {
  const { grid, row, clipboard } = await openGrid(page)
  await drag(page, row(2), row(4))
  await expect(grid.locator('tr[aria-selected=true] .row-index')).toHaveText(['2', '3', '4'])
  await row(6).click({ modifiers: ['Meta'] })
  await page.keyboard.down('Meta')
  await drag(page, row(3), row(4))
  await page.keyboard.up('Meta')
  await page.keyboard.press('Meta+c')
  await expect.poll(clipboard).toBe('2\t2\t3\t4\t5\ts0\tr2\tNULL\n6\t6\t7\t8\t9\ts0\tr6\tNULL')
})

test('框选与键盘扩选可按显示顺序复制，跨列统计显示分列明细', async ({ page }) => {
  const { grid, cell, header, clipboard } = await openGrid(page)
  await drag(page, cell(1, 2), cell(2, 3))
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Meta+Shift+c')
  await expect.poll(clipboard).toBe('a\tb\n1\t2\n2\t3\n3\t4')
  const stats = grid.getByRole('button', { name: '选区统计' })
  await expect(stats).toContainText('求和 15')
  await expect(stats).toContainText('均值 2.5')
  await stats.click()
  const dialog = page.getByRole('dialog', { name: '选区统计' })
  await expect(dialog.getByRole('row').filter({ hasText: 'a' }).first()).toContainText('6')
  await page.keyboard.press('Escape')
  await header('b').click()
  await header('id').click({ modifiers: ['Meta'] })
  await expect(stats).toContainText('求和 10200')
  await page.keyboard.press('Meta+c')
  await expect.poll(async () => (await clipboard())?.split('\n')[0]).toBe('1\t2')
  await cell(1, 2).click()
  await cell(3, 3).click({ modifiers: ['Meta'] })
  await expect(stats).toContainText('求和 5')
  await page.keyboard.press('Meta+c')
  await expect.poll(clipboard).toBe('1\t\n\t4')
})

test('拖列时数据跟随原字段，刷新仍保留顺序，编辑预览定位正确', async ({ page }) => {
  const { grid, header, cell, clipboard } = await openGrid(page)
  await header('b').click()
  await header('a').click({ modifiers: ['Meta'] })
  await drag(page, header('b'), header('id'))
  await expect(grid.locator('thead b').first()).toHaveText('b')
  await page.keyboard.press('Meta+c')
  await expect.poll(async () => (await clipboard())?.split('\n')[0]).toBe('2\t1')
  await grid.getByTitle('刷新', { exact: true }).click()
  await expect(cell(2, 1)).toHaveText('3')
  await cell(2, 1).dblclick()
  await grid.locator('.cell-editor').fill('55')
  await page.keyboard.press('Enter')
  await grid.getByText('提交 1').click()
  await expect(page.getByRole('dialog')).toContainText('id = 2')
  await expect(page.getByRole('dialog').getByText('b', { exact: true })).toBeVisible()
})

test('冻结不相邻列、隐藏列，重开表后可从字段管理恢复原布局', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 })
  const { grid, header, cell, clipboard } = await openGrid(page)
  const menu = page.locator('.cell-menu')
  await header('b').click()
  await header('id').click({ modifiers: ['Meta'] })
  await header('b').click({ button: 'right' })
  await menu.getByText('冻结选中列').click()
  const names = grid.locator('thead b')
  await expect(names).toHaveText(['id', 'b', 'a', 'c', 'd', 'status', 'tag', 'note'])
  const first = await cell(1, 2).boundingBox()
  await grid.locator('.grid-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await expect.poll(async () => (await cell(1, 2).boundingBox())!.x).toBe(first!.x)
  await header('status').click({ button: 'right' })
  await menu.getByText('隐藏此列').click()
  await expect(header('status')).toHaveCount(0)
  await grid.getByRole('button', { name: '管理列' }).click()
  const dialog = page.getByRole('dialog', { name: '管理列' })
  await dialog.getByRole('searchbox').fill('sta')
  await expect(dialog.getByText('status', { exact: true })).toBeVisible()
  await dialog.getByText('完成').click()
  await page.locator('.tab').first().getByTitle('关闭标签').click()
  await page.locator('.tree-row').getByText('records', { exact: true }).click()
  await expect(names).toHaveText(['id', 'b', 'a', 'c', 'd', 'tag', 'note'])
  await header('b').click({ button: 'right' })
  await menu.getByText('复制列名', { exact: true }).click()
  await expect.poll(clipboard).toBe('b')
  await grid.getByRole('button', { name: '管理列' }).click()
  await dialog.getByText('重置布局').click()
  await dialog.getByText('完成').click()
  await expect(names).toHaveText(['id', 'a', 'b', 'c', 'd', 'status', 'tag', 'note'])
})

test('比较不相邻的行并切换差异列，右键隐藏相同数据保留原记录', async ({ page }) => {
  const { grid, header, cell, row } = await openGrid(page)
  await row(1).click()
  await row(3).click({ modifiers: ['Meta'] })
  await cell(1, 2).click({ button: 'right' })
  await expect(page.locator('.cell-menu').getByText('对比所选行')).toBeVisible({ timeout: 1800 })
  await page.locator('.cell-menu').getByText('对比所选行').click()
  const dialog = page.getByRole('dialog', { name: '对比所选行' })
  await expect(dialog.getByRole('columnheader')).toHaveText(['字段', '第 1 行', '第 3 行'])
  await expect(dialog.getByText('status', { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('row').filter({ hasText: 'tag' }).locator('td')).toHaveText(['r1', 'r3'])
  await dialog.getByLabel('只看差异').uncheck()
  await expect(dialog.getByText('status', { exact: true })).toBeVisible()
  await dialog.getByText('关闭', { exact: true }).click()
  await row(3).click({ button: 'right' })
  await page.locator('.cell-menu').getByText('隐藏相同值列').click()
  await expect(header('status')).toHaveCount(0)
  await expect(header('note')).toHaveCount(0)
  await expect(grid.locator('thead b')).toHaveText(['id', 'a', 'b', 'c', 'd', 'tag'])
  await expect(grid.locator('tbody tr')).toHaveCount(100)
})

test('取消多选中的最后点击项，复制和编辑只作用于仍选中的记录', async ({ page }) => {
  const { row, cell, clipboard, grid } = await openGrid(page)
  await row(2).click()
  await row(4).click({ modifiers: ['Meta'] })
  await row(4).click({ modifiers: ['Meta'] })
  await page.keyboard.press('Meta+c')
  await expect.poll(clipboard).toBe('2\t2\t3\t4\t5\ts0\tr2\tNULL')
  await cell(1, 3).click()
  await cell(4, 2).click({ modifiers: ['Meta'] })
  await cell(4, 2).click({ modifiers: ['Meta'] })
  await page.keyboard.press('Enter')
  await expect(cell(1, 3).locator('.cell-editor')).toHaveValue('2')
  await page.keyboard.press('Escape')
  await grid.locator('thead b').first().click()
  await expect(grid.getByTitle('删除行', { exact: true })).toBeDisabled()
})

test('统计用原始十进制数值，忽略文本编号及 NULL，单项可复制', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (t: string) => sessionStorage.setItem('stat', t) },
    }),
  )
  await connectTestSession(page, (r) => {
    if (r.action === 'query')
      return {
        sets: [
          {
            columns: [
              { name: 'amount', ty: 'decimal(25,4)' },
              { name: 'code', ty: 'varchar' },
            ],
            rows: [
              ['10000000000000001.20', '05'],
              ['0.10', '30'],
              [null, '100'],
              ['0.00', '00'],
            ],
          },
        ],
      }
    return []
  })
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText('select amount, code from invoice')
  await page.keyboard.press('Meta+Enter')
  const grid = page.locator('.grid-view:visible')
  await grid.locator('th').first().click()
  await grid.getByRole('button', { name: '选区统计' }).click()
  const dialog = page.getByRole('dialog', { name: '选区统计' })
  const total = dialog.getByRole('row').filter({ hasText: '合计' })
  await expect(total.getByRole('cell')).toHaveText([
    '8',
    '3',
    '1',
    '10000000000000001.3',
    '3333333333333333.766666666667',
    '0',
    '10000000000000001.2',
    '0.1',
    '3',
  ])
  await total.getByTitle('复制求和').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('stat'))).toBe('10000000000000001.3')
  await expect(dialog.getByRole('row').filter({ hasText: 'code' }).getByRole('cell').nth(3)).toHaveText('—')
})

test('冻结多列再缩窄窗口，末列仍能滚动到可操作位置', async ({ page }) => {
  const { grid, header, cell } = await openGrid(page)
  await header('tag').click({ button: 'right' })
  await page.locator('.cell-menu').getByText('冻结到此列').click()
  await page.setViewportSize({ width: 880, height: 560 })
  await grid.locator('.grid-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await cell(1, 8).click({ timeout: 2000 })
  await expect(cell(1, 8)).toHaveClass(/cursor/)
  await expect(cell(1, 1)).toHaveClass(/pinned/)
})

test('选中多行可从工具栏复制，不能把它们当作单行粘贴', async ({ page }) => {
  const { row, grid, clipboard } = await openGrid(page)
  await row(3).click()
  await row(5).click({ modifiers: ['Shift'] })
  await grid.getByRole('button', { name: '复制所选行' }).click({ timeout: 2000 })
  await expect
    .poll(async () => (await clipboard())?.split('\n').map((line) => line.split('\t')[0]))
    .toEqual(['3', '4', '5'])
  await grid.getByText('新增行').click()
  await expect(grid.getByRole('button', { name: '粘贴整行' })).toBeDisabled()
})

test('小数点后超过 12 位的数参与平均值计算仍保留精度', async ({ page }) => {
  await connectTestSession(page, (r) =>
    r.action === 'query'
      ? { sets: [{ columns: [{ name: 'rate', ty: 'NUMERIC' }], rows: [['1e-18'], ['2e-18']] }] }
      : [],
  )
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText('select rate from rates')
  await page.keyboard.press('Meta+Enter')
  const grid = page.locator('.grid-view:visible')
  await grid.locator('th b').first().click()
  await expect(grid.getByLabel('选区统计')).toContainText('均值 0.0000000000000000015', { timeout: 1800 })
})

test('多列冻结后还可直接复制，Esc 先关菜单再清除选择', async ({ page }) => {
  const { grid, header, clipboard } = await openGrid(page)
  await header('b').click()
  await header('d').click({ modifiers: ['Shift'] })
  await header('b').click({ button: 'right' })
  await page.locator('.cell-menu').getByText('冻结选中列').click()
  const selected = grid.locator('th[aria-selected=true] b')
  await expect(selected).toHaveText(['b', 'c', 'd'], { timeout: 2000 })
  await page.keyboard.press('Meta+Shift+c')
  await expect.poll(async () => (await clipboard())?.split('\n')[0]).toBe('b\tc\td')
  await header('d').click({ button: 'right' })
  await page.keyboard.press('Escape')
  await expect(page.locator('.cell-menu')).toHaveCount(0)
  await expect(selected).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(selected).toHaveCount(0)
})

test('同名列按原位置取值，查询布局只随相同目标和语句恢复', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (t: string) => sessionStorage.setItem('copied', t) },
    }),
  )
  await connectTestSession(page, (r) =>
    r.action === 'query'
      ? {
          sets: [
            {
              columns: [
                { name: 'id', ty: 'int4' },
                { name: 'id', ty: 'int4' },
              ],
              rows: [
                ['1', '71'],
                ['2', '72'],
              ],
            },
          ],
        }
      : [],
  )
  await page.getByRole('banner').getByText('新建查询').click()
  const run = async (sql: string) => {
    await page.getByLabel('SQL 编辑器').click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.insertText(sql)
    await page.keyboard.press('Meta+Enter')
  }
  const first = 'select a.id, b.id from a, b'
  await run(first)
  const grid = page.locator('.grid-view:visible')
  const headers = grid.locator('thead b')
  await drag(page, headers.nth(1), headers.nth(0))
  const columns = grid.locator('tbody tr').first().locator('td')
  await expect(columns).toHaveText(['1', '71', '1'])
  await headers.first().click()
  await expect(grid.getByLabel('选区统计')).toContainText('求和 143')
  await page.keyboard.press('Meta+c')
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied'))).toBe('71\n72')
  await run(first + ' limit 2')
  await expect(columns).toHaveText(['1', '1', '71'])
  await run(first)
  await expect(columns).toHaveText(['1', '71', '1'])
  const stored = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith('helios.grid.'))
      .map((k) => [k, localStorage.getItem(k)]),
  )
  expect(stored).toHaveLength(1)
  expect(JSON.stringify(stored)).not.toContain(first)
})
