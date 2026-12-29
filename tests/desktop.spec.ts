import { test, expect, type Page } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('region', { name: '工作区概览' })).toBeVisible()
})
test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((e) => e.message)).toEqual([])
})
async function demo(page: Page) {
  await page.getByText('查看示例', { exact: true }).click()
  await expect(page.locator('.results tbody tr')).toHaveCount(50)
  await expect(page.locator('.tree-row').getByText('orders', { exact: true })).toBeVisible()
}
async function edit(page: Page, r: number, c: number, text: string) {
  const cell = page.locator('.grid-view:visible tbody tr').nth(r).locator('td').nth(c)
  await cell.dblclick()
  await cell.locator('input').fill(text)
  await cell.locator('input').press('Enter')
  await expect(cell).toHaveText(text)
}
async function commit(page: Page) {
  await page.locator('.commit:visible').click()
  await page.getByText('确认提交', { exact: true }).click()
  await expect(page.locator('dialog')).not.toBeVisible()
  await expect(page.locator('.grid-view:visible button[title="刷新"]')).toBeEnabled()
}
test('新建、保存、重新打开和删除连接，密码不入本地配置', async ({ page }) => {
  await page.locator('.shortcuts').getByText('新建连接').click()
  await page.getByText('PostgreSQL', { exact: true }).click()
  await expect(page.getByLabel('端口')).toHaveValue('5432')
  await page.getByPlaceholder('我的数据库').fill('开发库')
  await page.getByPlaceholder('输入密码').fill('test-only-no-secret')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.reload()
  await expect(page.locator('.tree-row.root')).toContainText('开发库')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('test-only-no-secret')
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.getByText('编辑连接', { exact: true }).click()
  await page.getByText('MySQL', { exact: true }).click()
  await expect(page.getByLabel('端口')).toHaveValue('3306')
  await page.getByPlaceholder('我的数据库').fill('项目库')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.locator('.tree-row.root')).toContainText('项目库')
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.getByText('删除连接', { exact: true }).click()
  await page.getByText('删除配置', { exact: true }).click()
  await expect(page.locator('.tree-row.root')).toHaveCount(0)
})
test('执行当前 SQL、选区、写入确认、历史和收藏', async ({ page }) => {
  await demo(page)
  await page.locator('.toolbar').getByText('新建查询').click()
  const editor = page.locator('.cm-content:visible')
  await editor.click()
  await page.keyboard.insertText('SELECT 7 AS lucky; SELECT 9 AS lucky;')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.results:visible tbody')).toContainText('9')
  await page.keyboard.press('Meta+ArrowLeft')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.results:visible tbody')).toContainText('7')
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText("UPDATE categories SET name = '服饰' WHERE id = 1;")
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('dialog .detail')).toContainText('helios_shop')
  await page.getByText('取消', { exact: true }).click()
  await editor.click()
  await page.keyboard.press('Meta+Enter')
  await page.getByText('确认执行', { exact: true }).click()
  await expect(page.locator('.query:visible')).toContainText('1 行受影响')
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist')).toHaveCount(4)
  await editor.click()
  await page.keyboard.press('Meta+s')
  await page.locator('dialog input').fill('分类变更')
  await page.getByRole('button', { name: '收藏', exact: true }).click()
  await expect(page.locator('.saved')).toContainText('分类变更.sql')
  await page.locator('.tree-row').getByText('categories', { exact: true }).click()
  await expect(page.locator('.grid-view:visible tbody tr').first()).toContainText('服饰')
  await page.reload()
  await page.locator('.shortcuts').getByText('历史', { exact: true }).click()
  await expect(page.locator('.hist')).toHaveCount(4)
  await expect(page.locator('.hist').first()).toContainText('UPDATE categories')
  await page.getByText('在本机保留历史').click()
  expect(await page.evaluate(() => localStorage.getItem('helios.history'))).toBeNull()
  await expect(page.locator('.hist')).toHaveCount(4)
  await page.locator('.about').getByText('SQL 库').click()
  await expect(page.locator('.saved')).toContainText('分类变更.sql')
})
test('修改、回滚、预览、提交、新增、删除和演示重置', async ({ page }) => {
  await demo(page)
  await page.locator('.tree-row').getByText('categories', { exact: true }).click()
  await edit(page, 0, 2, '临时值')
  await page.locator('.grid-view:visible').getByText('回滚', { exact: true }).click()
  await page.locator('dialog .destructive').click()
  const rows = page.locator('.grid-view:visible tbody tr')
  await expect(rows.first()).toContainText('数码')
  await edit(page, 0, 2, '正式修改')
  await page.locator('.commit:visible').click()
  await expect(page.locator('dialog')).toContainText('正式修改')
  await page.locator('dialog').getByText('取消').click()
  await commit(page)
  await expect(rows.first()).toContainText('正式修改')
  await page.locator('.grid-view:visible').getByText('新增行').click()
  await edit(page, 0, 2, '新分类')
  await commit(page)
  await expect(rows).toHaveCount(6)
  await expect(rows.last()).toContainText('新分类')
  await rows.last().locator('td').last().click()
  await page.locator('.grid-view:visible').getByTitle('删除行').click()
  await commit(page)
  await expect(rows).toHaveCount(5)
  await page.getByTitle('退出演示').click()
  await page.locator('dialog .destructive').click()
  await demo(page)
  await page.locator('.tree-row').getByText('categories', { exact: true }).click()
  await expect(rows.first()).toContainText('数码')
})
test('复制整行后粘贴到新增行，保留原记录并由数据库分配新主键', async ({ page }) => {
  await demo(page)
  await page.locator('.tree-row').getByText('products', { exact: true }).click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  const paste = grid.getByRole('button', { name: '粘贴整行' })
  await rows.first().getByText('无线机械键盘').click()
  await grid.getByRole('button', { name: '复制整行' }).click()
  await expect(paste).toBeDisabled()
  await grid.getByText('新增行').click()
  await paste.click()
  await expect(rows.first().locator('td')).toHaveText(['+', 'DEFAULT', '无线机械键盘', '数码', '459', '19'])
  await edit(page, 0, 2, '备用键盘')
  await expect(grid.locator('.commit')).toHaveText('提交 1')
  await commit(page)
  await expect(rows).toHaveCount(17)
  await expect(rows.first().locator('td')).toHaveText(['1', '1', '无线机械键盘', '数码', '459', '19'])
  await expect(rows.last().locator('td')).toHaveText(['17', '17', '备用键盘', '数码', '459', '19'])
})
test('从查询页切回表格，点行号复制后新增并直接 ⌘V，粘贴不会落入 SQL 编辑器', async ({ page }) => {
  await demo(page)
  const sql = await page.locator('.cm-content:visible').innerText()
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  await rows.nth(1).locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await page.keyboard.press('Meta+v')
  await expect(rows.first().getByText('已发货')).toBeVisible()
  await page.locator('.tab').last().click()
  await expect(page.locator('.cm-content:visible')).toHaveText(sql, { useInnerText: true })
})
test('点行号用 ⌘C 复制整行，新增后直接 ⌘V 粘贴，包括 NULL 和未提交的编辑', async ({ page }) => {
  await demo(page)
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  await edit(page, 1, 6, '待核对')
  await rows.nth(1).locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await page.keyboard.press('Meta+v')
  await expect(rows.first().locator('td')).toHaveText([
    '+',
    'DEFAULT',
    '13',
    '11',
    '2',
    '598',
    '待核对',
    '2026-11-01 10:30:42',
    'NULL',
  ])
  await expect(grid.locator('.commit')).toHaveText('提交 2')
  await grid.getByText('回滚').click()
  await page.locator('dialog .destructive').click()
  await expect(rows.nth(1)).toContainText('已发货')
  await expect(grid.locator('.commit')).toBeDisabled()
})
test('整行也可复制为文本，编辑框内仍按普通文本粘贴，复制单元格后不再粘贴旧行', async ({ page }) => {
  await demo(page)
  await page.locator('.tree-row').getByText('products', { exact: true }).click()
  const grid = page.locator('.grid-view:visible')
  const first = grid.locator('tbody tr').first()
  await first.getByText('无线机械键盘').click()
  await page.keyboard.press('Meta+c')
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await first.locator('td').nth(2).dblclick()
  const input = first.getByRole('textbox')
  await input.press('Meta+v')
  await expect(input).toHaveValue('1\t无线机械键盘\t数码\t459\t19')
  await input.press('Escape')
  await grid.getByText('无线机械键盘').click()
  await page.keyboard.press('Meta+c')
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+v')
  await expect(grid.getByRole('button', { name: '粘贴整行' })).toBeDisabled()
  await expect(first.locator('td')).toHaveText(['+', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT'])
})
test('切换表重新复制后，粘贴按钮和 ⌘V 都不会填入旧数据', async ({ page }) => {
  await demo(page)
  const grid = page.locator('.grid-view:visible')
  const first = grid.locator('tbody tr').first()
  await page.locator('.tree-row').getByText('products', { exact: true }).click()
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await page.locator('.tab').first().click()
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await page.locator('.tree-row').getByText('products', { exact: true }).click()
  await grid.getByText('新增行').click()
  await expect(grid.getByRole('button', { name: '粘贴整行' })).toBeDisabled()
  await page.keyboard.press('Meta+v')
  await expect(first.locator('td')).toHaveText(['+', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT'])
})
test('系统剪贴板不可用时保留原值，提示填写手动主键并由数据库重算生成列', async ({ page }) => {
  await demo(page)
  await page.locator('.cm-content:visible').click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText(`CREATE TABLE labels (
    code TEXT PRIMARY KEY, name TEXT, note TEXT, tag TEXT, caption TEXT AS (code || '-label')
  );
  INSERT INTO labels (code, name, note, tag) VALUES ('A', '', NULL, 'NULL');`)
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+Enter')
  await page.getByText('确认执行', { exact: true }).click()
  await page.locator('.tree-row').getByText('labels', { exact: true }).click()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
  })
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  await rows.first().locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await page.keyboard.press('Meta+v')
  await expect(rows.first().locator('td')).toHaveText(['+', 'DEFAULT', "''", 'NULL', 'NULL', 'DEFAULT'])
  await expect(page.getByRole('status')).toContainText('请填写主键 code')
  await edit(page, 0, 1, 'B')
  await grid.getByRole('button', { name: '粘贴整行' }).click()
  await commit(page)
  const cells = rows.last().locator('td')
  await expect(cells).toHaveText(['2', 'B', "''", 'NULL', 'NULL', 'B-label'])
  await expect(cells.nth(3)).toHaveClass(/muted/)
  await expect(cells.nth(4)).not.toHaveClass(/muted/)
})
test('表分页、排序、筛选、只读视图与主题', async ({ page }) => {
  await demo(page)
  await page.locator('.tab').first().click()
  const rows = page.locator('.grid-view:visible tbody tr')
  await expect(rows).toHaveCount(100)
  await page.getByTitle('下一页').click()
  await expect(rows).toHaveCount(58)
  await page.getByTitle('首页').click()
  await expect(rows).toHaveCount(100)
  await page.locator('.data:visible th').nth(1).click()
  await expect(page.locator('button[title="刷新"]:visible')).toBeEnabled()
  await page.locator('.data:visible th').nth(1).click()
  await expect(rows.first()).toContainText('10158')
  await page.locator('.clause:visible').first().click()
  await page.getByLabel('筛选字段').selectOption('status')
  await page.getByPlaceholder('筛选值').fill('待付款')
  await page.getByText('应用', { exact: true }).click()
  await expect(rows).toHaveCount(22)
  await page.locator('.tree-row').getByText('视图').click()
  await page.getByText('paid_orders', { exact: true }).click()
  await expect(page.locator('.grid-view:visible')).toContainText('仅可浏览')
  await expect(page.locator('.grid-view:visible .commit')).toHaveCount(0)
  await page.getByTitle('切换到深色').click()
  await expect(page.locator('html')).toHaveClass('dark')
  await page.setViewportSize({ width: 880, height: 560 })
  await expect(page.locator('.side-head').first()).toBeVisible()
  await page.getByTitle('收起连接栏').click()
  await expect(page.locator('.sidebar')).toBeHidden()
})
test('同一批变更违反约束时完整回滚，保留待提交草稿', async ({ page }) => {
  await demo(page)
  await page.locator('.tree-row').getByText('categories', { exact: true }).click()
  await edit(page, 0, 2, '临时值')
  await edit(page, 1, 2, '临时值')
  await page.locator('.commit:visible').click()
  await page.getByText('确认提交', { exact: true }).click()
  await expect(page.locator('dialog .failure')).toContainText('UNIQUE')
  await page.locator('dialog').getByText('取消').click()
  await expect(page.locator('.grid-view:visible td.modified')).toHaveCount(2)
  await page.locator('.grid-view:visible').getByText('回滚').click()
  await page.locator('dialog .destructive').click()
  await page.locator('.grid-view:visible button[title="刷新"]').click()
  await expect(page.locator('.grid-view:visible tbody tr').first()).toContainText('数码')
})

test('工作区只统计真实配置，导入前可选择，敏感字段不会保存', async ({ page }) => {
  const home = page.locator('.home')
  await expect(home.locator('.stat strong')).toHaveText(['0', '0', '0'])
  await home.getByText('导入连接').click()
  const sample = {
    db_type: 'postgres',
    name: '报表',
    host: '192.0.2.13',
    port: 5432,
    username: 'reader',
    database: 'reports',
    password: 'not-for-storage',
    init_script: 'secret-init-sql',
    save_password: true,
  }
  const connections = [
    sample,
    sample,
    { ...sample, db_type: 'mysql', name: '订单', port: 3306 },
    { ...sample, name: '内网', host: 'db.example', transport_layers: [{ type: 'ssh' }] },
    { ...sample, db_type: 'redis' },
    { ...sample, host: 'db.test', name: '忽略这个' },
  ]
  const chooser = page.locator('dialog input[type=file]')
  await chooser.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
  await expect(page.locator('dialog .failure')).toBeVisible()
  await chooser.setInputFiles({
    name: 'sample.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'dbx-config', connections })),
  })
  await expect(page.locator('dialog label')).toHaveCount(3)
  await page.locator('dialog label').last().click()
  await expect(home.locator('.stat strong')).toHaveText(['0', '0', '0'])
  await page.getByText('导入所选 (2)').click()
  await expect(home.locator('.stat strong')).toHaveText(['2', '0', '2'])
  await expect(home.locator('.quick .entry')).toHaveCount(2)
  await expect(home).toContainText('192.***.***.13:****')
  await expect(home).not.toContainText('192.0.2.13')
  const stored = await page.evaluate(() => localStorage.getItem('helios.profiles')!)
  expect(stored).not.toContain('not-for-storage')
  expect(stored).not.toContain('secret-init-sql')
  expect(JSON.parse(stored)[0]).toMatchObject({ tls: true, remember: false })
  await home.locator('.quick .entry').first().click()
  await expect(page.locator('dialog')).toContainText('连接到 报表')
  await page.getByText('取消', { exact: true }).click()
  await expect(page.locator('.tab')).toHaveCount(0)
  await demo(page)
  await page.locator('.tab .icon').last().click()
  await page.locator('.tab .icon').last().click()
  await expect(home.locator('.stat strong')).toHaveText(['2', '0', '2'])
  await expect(home.getByText('返回演示')).toBeVisible()
})
test('快速开始优先显示最近使用的五个连接，历史查询打开收藏但不执行', async ({ page }) => {
  await page.evaluate(() => {
    const profiles = Array.from({ length: 7 }, (_, i) => ({
      id: 'p' + i,
      name: '仓库' + i,
      kind: 'mysql',
      host: 'db.example.test',
      port: 3306,
      user: 'reader',
      database: 'shop',
      remember: false,
      tls: true,
      color: '',
    }))
    const saved = profiles.map((p, i) => ({
      id: p.id,
      key: 'sql' + i,
      title: 'SQL ' + i,
      db: 'shop',
      sql: 'SELECT ' + i,
      openCount: i,
    }))
    localStorage.setItem('helios.profiles', JSON.stringify(profiles))
    localStorage.setItem('helios.recentIds', JSON.stringify(['p5', 'p3']))
    localStorage.setItem('helios.library', JSON.stringify(saved))
  })
  await page.reload()
  await expect(page.locator('.quick .entry')).toHaveCount(5)
  await expect(page.locator('.quick .entry').first()).toContainText('仓库5')
  await expect(page.locator('.saved-queries .entry')).toHaveCount(6)
  await expect(page.locator('.saved-queries .entry').first()).toContainText('SQL 6')
  await page.locator('.saved-queries .entry').first().click()
  await expect(page.locator('.cm-content')).toContainText('SELECT 6')
  await expect(page.locator('.results')).toHaveCount(0)
  await page.getByTitle('关闭标签').click()
  await page.reload()
  await expect(page.locator('.saved-queries .entry').first()).toContainText('已打开 7 次')
  await page.locator('.shortcuts').getByText('历史', { exact: true }).click()
  await expect(page.locator('.hist')).toHaveCount(0)
  await page.setViewportSize({ width: 880, height: 560 })
  await page.getByTitle('切换到深色').click()
  expect(await page.locator('.home').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
