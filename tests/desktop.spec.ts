import { openWorkspace } from './grid-session'
import { connectTestSession } from './session'
import { test, expect, type Page } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('region', { name: '工作区概览' })).toBeVisible()
})
test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((e) => e.message)).toEqual([])
})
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
  await openWorkspace(page)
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
  await page.keyboard.insertText("UPDATE codes SET name = '修改后' WHERE id = 1;")
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('dialog .detail')).toContainText('main')
  await page.getByText('取消', { exact: true }).click()
  await editor.click()
  await page.keyboard.press('Meta+Enter')
  await page.getByText('确认执行', { exact: true }).click()
  await expect(page.locator('.query:visible')).toContainText('1 行受影响')
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist')).toHaveCount(4)
  await editor.click()
  await page.keyboard.press('Meta+s')
  await page.locator('dialog input').fill('名称变更')
  await page.getByRole('button', { name: '收藏', exact: true }).click()
  await expect(page.locator('.saved')).toContainText('名称变更.sql')
  await page.locator('.tree-row').getByText('codes', { exact: true }).click()
  await expect(page.locator('.grid-view:visible tbody tr').first()).toContainText('修改后')
  await page.reload()
  await page.getByTitle('执行历史 (⌘⇧H)', { exact: true }).first().click()
  await expect(page.locator('.hist')).toHaveCount(4)
  await expect(page.locator('.hist').first()).toContainText('UPDATE codes')
  await page.getByText('在本机保留历史').click()
  expect(await page.evaluate(() => localStorage.getItem('helios.history'))).toBeNull()
  await expect(page.locator('.hist')).toHaveCount(4)
  await page.getByTitle('SQL 库 (⌘⇧L)', { exact: true }).click()
  await expect(page.locator('.saved')).toContainText('名称变更.sql')
})
test('拖选中间一条 SQL 时选区可见，运行按钮和快捷键只执行选中内容', async ({ page }) => {
  const queries: string[] = []
  await connectTestSession(page, (request) => {
    if (request.action !== 'query') return []
    queries.push(request.sql)
    return { columns: [{ name: 'value', ty: 'int' }], rows: [['2']], affected: 0 }
  })
  await page.getByRole('banner').getByText('新建查询').click()
  const editor = page.getByLabel('SQL 编辑器')
  const selected = 'SELECT 2 AS value'
  await editor.click()
  await page.keyboard.insertText(`SELECT 1;\n${selected};\nSELECT 3;`)
  const middle = editor.locator('.cm-line').nth(1)
  await middle.dragTo(middle, { sourcePosition: { x: 1, y: 8 } })
  await expect(page.locator('.cm-selectionBackground')).toBeVisible()
  await expect(middle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.getByTitle('运行选中内容或当前语句 (⌘↵)').click()
  await expect(page.locator('.results tbody')).toBeVisible()
  expect(queries).toEqual([selected + ';'])
  // Exclude the semicolon to distinguish the selection from the full statement.
  await editor.press('Shift+ArrowLeft')
  await editor.press('Meta+Enter')
  await expect.poll(() => queries).toEqual([selected + ';', selected])
  await editor.press('ArrowRight')
  await expect(middle).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})
test('修改、回滚、预览、提交、新增、删除和刷新', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tree-row').getByText('codes', { exact: true }).click()
  await edit(page, 0, 2, '临时值')
  await page.locator('.grid-view:visible').getByText('回滚', { exact: true }).click()
  await page.locator('dialog .destructive').click()
  const rows = page.locator('.grid-view:visible tbody tr')
  await expect(rows.first()).toContainText('A')
  await edit(page, 0, 2, '正式修改')
  await page.locator('.commit:visible').click()
  await expect(page.locator('dialog')).toContainText('正式修改')
  await page.locator('dialog').getByText('取消').click()
  await commit(page)
  await expect(rows.first()).toContainText('正式修改')
  await page.locator('.grid-view:visible').getByText('新增行').click()
  await edit(page, 0, 2, '新值')
  await commit(page)
  await expect(rows).toHaveCount(3)
  await expect(rows.last()).toContainText('新值')
  await rows.last().locator('td').last().click()
  await page.locator('.grid-view:visible').getByTitle('删除行').click()
  await commit(page)
  await expect(rows).toHaveCount(2)
  await page.locator('.grid-view:visible button[title="刷新"]').click()
  await expect(rows.first()).toContainText('正式修改')
})
test('复制整行后粘贴到新增行，保留原记录并由数据库分配新主键', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tree-row').getByText('items', { exact: true }).click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  const paste = grid.getByRole('button', { name: '粘贴整行' })
  await rows.first().getByText('item-1').click()
  await grid.getByRole('button', { name: '复制整行' }).click()
  await expect(paste).toBeDisabled()
  await grid.getByText('新增行').click()
  await paste.click()
  await expect(rows.first().locator('td')).toHaveText(['+', 'DEFAULT', 'item-1', 'A', '2', '3'])
  await edit(page, 0, 2, 'item-2')
  await expect(grid.locator('.commit')).toHaveText('提交 1')
  await commit(page)
  await expect(rows).toHaveCount(2)
  await expect(rows.first().locator('td')).toHaveText(['1', '1', 'item-1', 'A', '2', '3'])
  await expect(rows.last().locator('td')).toHaveText(['2', '2', 'item-2', 'A', '2', '3'])
})
test('从查询页切回表格，点行号复制后新增并直接 ⌘V，粘贴不会落入 SQL 编辑器', async ({ page }) => {
  await openWorkspace(page)
  const sql = await page.locator('.cm-content:visible').innerText()
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  await rows.nth(1).locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await page.keyboard.press('Meta+v')
  await expect(rows.first().getByText('s0')).toBeVisible()
  await page.locator('.tab').last().click()
  await expect(page.locator('.cm-content:visible')).toHaveText(sql, { useInnerText: true })
})
test('点行号用 ⌘C 复制整行，新增后直接 ⌘V 粘贴，包括 NULL 和未提交的编辑', async ({ page }) => {
  await openWorkspace(page)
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
    '2',
    '3',
    '4',
    '5',
    '待核对',
    'r2',
    'NULL',
  ])
  await expect(grid.locator('.commit')).toHaveText('提交 2')
  await grid.getByText('回滚').click()
  await page.locator('dialog .destructive').click()
  await expect(rows.nth(1)).toContainText('s0')
  await expect(grid.locator('.commit')).toBeDisabled()
})
test('整行也可复制为文本，编辑框内仍按普通文本粘贴，复制单元格后不再粘贴旧行', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tree-row').getByText('items', { exact: true }).click()
  const grid = page.locator('.grid-view:visible')
  const first = grid.locator('tbody tr').first()
  await first.getByText('item-1').click()
  await page.keyboard.press('Meta+c')
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await grid.getByText('新增行').click()
  await first.locator('td').nth(2).dblclick()
  const input = first.getByRole('textbox')
  await input.press('Meta+v')
  await expect(input).toHaveValue('1\titem-1\tA\t2\t3')
  await input.press('Escape')
  await grid.getByText('item-1').click()
  await page.keyboard.press('Meta+c')
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+v')
  await expect(grid.getByRole('button', { name: '粘贴整行' })).toBeDisabled()
  await expect(first.locator('td')).toHaveText(['+', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT'])
})
test('切换表重新复制后，粘贴按钮和 ⌘V 都不会填入旧数据', async ({ page }) => {
  await openWorkspace(page)
  const grid = page.locator('.grid-view:visible')
  const first = grid.locator('tbody tr').first()
  await page.locator('.tree-row').getByText('items', { exact: true }).click()
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await page.locator('.tab').first().click()
  await first.locator('.row-index').click()
  await page.keyboard.press('Meta+c')
  await page.locator('.tree-row').getByText('items', { exact: true }).click()
  await grid.getByText('新增行').click()
  await expect(grid.getByRole('button', { name: '粘贴整行' })).toBeDisabled()
  await page.keyboard.press('Meta+v')
  await expect(first.locator('td')).toHaveText(['+', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT', 'DEFAULT'])
})
test('系统剪贴板不可用时保留原值，提示填写手动主键并由数据库重算生成列', async ({ page }) => {
  await openWorkspace(page)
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
  await expect(rows.first().locator('td')).toHaveText(['+', 'DEFAULT', '', 'NULL', 'NULL', 'DEFAULT'])
  await expect(page.getByRole('status')).toContainText('请填写主键 code')
  await edit(page, 0, 1, 'B')
  await grid.getByRole('button', { name: '粘贴整行' }).click()
  await commit(page)
  const cells = rows.last().locator('td')
  await expect(cells).toHaveText(['2', 'B', '', 'NULL', 'NULL', 'B-label'])
  await expect(cells.nth(2)).not.toHaveClass(/muted/)
  await expect(cells.nth(3)).toHaveClass(/muted/)
  await expect(cells.nth(4)).not.toHaveClass(/muted/)
})
test('表格只预览第一行非空文本，多行 JSON 和长文本保持单行高度', async ({ page }) => {
  const json = '{\n  "input": "第一行",\n  "model": "demo"\n}'
  const long = '长'.repeat(256)
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['jobs', 'BASE TABLE']]
    if (request.action !== 'page') throw Error(request.action)
    return {
      columns: [{ name: 'executor_param', ty: 'text' }],
      rows: [['普通文本'], [json], [' \r\n\t\r\n  标题\r正文'], ['\n \n'], [long + '结尾']],
    }
  })
  await page.locator('.tree-row').getByText('jobs').click()
  const rows = page.locator('.grid-view tbody tr')
  await expect(rows).toHaveCount(5)
  expect(await rows.locator('td:last-child').allTextContents()).toEqual([
    '普通文本',
    '{',
    '  标题',
    '',
    long + '...',
  ])
  const heights = await rows.evaluateAll((list) => list.map((row) => row.clientHeight))
  expect(heights).toEqual([26, 26, 26, 26, 26])
})
test('查询结果的单行预览可打开完整 JSON，复制保留原始换行', async ({ page }) => {
  await openWorkspace(page)
  const sql = page.locator('.cm-content:visible')
  await sql.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText(`SELECT '{' || char(10) || '"input":"测试"}' AS executor_param`)
  await page.keyboard.press('Meta+Enter')
  const cell = page.locator('.results:visible tbody td:last-child')
  await expect(cell).toHaveText('{')
  await cell.hover()
  await cell.getByRole('button', { name: '单元格详情' }).click()
  const dialog = page.getByRole('dialog', { name: '单元格详情' })
  expect(await dialog.locator('pre').textContent()).toBe('{\n  "input": "测试"\n}')
  await dialog.getByRole('button', { name: '复制原文' }).click()
  await dialog.locator('footer').getByText('关闭').click()
  await sql.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+v')
  await expect(sql.locator('.cm-line')).toHaveText(['{', '"input":"测试"}'])
})
test('双击多行单元格时编辑完整原文，提交后仍只预览第一行', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.cm-content:visible').click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText("UPDATE codes SET name='标题' || char(10) || '内容' WHERE id=1")
  await page.keyboard.press('Meta+Enter')
  await page.getByText('确认执行', { exact: true }).click()
  await page.locator('.tree-row').getByText('codes', { exact: true }).click()
  const cell = page.locator('.grid-view:visible tbody tr:first-child td:last-child')
  await expect(cell).toHaveText('标题')
  await cell.dblclick()
  const editor = page.getByRole('dialog', { name: '编辑单元格' })
  await expect(editor.getByRole('textbox')).toHaveValue('标题\n内容')
  await editor.getByRole('textbox').fill('标题\n修改后的内容')
  await editor.getByText('暂存').click()
  await commit(page)
  await expect(cell).toHaveText('标题')
  await cell.click({ button: 'right' })
  await page.getByText('单元格详情', { exact: true }).click()
  expect(await page.locator('dialog pre').textContent()).toBe('标题\n修改后的内容')
})
test('表分页、排序、筛选、只读视图与主题', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tab').first().click()
  const rows = page.locator('.grid-view:visible tbody tr')
  await expect(rows).toHaveCount(100)
  await page.getByTitle('下一页').click()
  await expect(rows).toHaveCount(1)
  await page.getByTitle('首页').click()
  await expect(rows).toHaveCount(100)
  await page.locator('.grid-view:visible').getByTitle('排序 · id', { exact: true }).click()
  await expect(page.locator('button[title="刷新"]:visible')).toBeEnabled()
  await page.locator('.grid-view:visible').getByTitle('排序 · id', { exact: true }).click()
  await expect(rows.first()).toContainText('101')
  await page.locator('.clause:visible').first().click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.grid-view:visible').getByRole('form', { name: '筛选记录' })).toBeVisible()
  await page.getByLabel('筛选字段').selectOption('status')
  await page.getByPlaceholder('筛选值').fill('s1')
  await page.getByText('应用', { exact: true }).click()
  await expect(rows).toHaveCount(51)
  await page.locator('.tree-row').getByText('视图').click()
  await page.getByText('active_records', { exact: true }).click()
  await expect(page.locator('.grid-view:visible')).toContainText('仅可浏览')
  await expect(page.locator('.grid-view:visible .commit')).toHaveCount(0)
  await page.getByTitle('切换到深色').click()
  await expect(page.locator('html')).toHaveClass('dark')
  await page.setViewportSize({ width: 880, height: 560 })
  await expect(page.locator('.side-head').first()).toBeVisible()
  await page.getByTitle('收起连接栏').click()
  await expect(page.locator('.sidebar')).toBeHidden()
})
test('WHERE 带入选中列，组合条件后回到首页，收起筛选条保留已应用条件', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  const where = grid.getByRole('button', { name: /^WHERE/ })
  const form = grid.getByRole('form', { name: '筛选记录' })
  const fields = form.getByLabel('筛选字段')
  const ops = form.getByLabel('条件', { exact: true })
  const values = form.getByLabel('筛选值')
  await grid.getByTitle('下一页').click()
  await expect(rows).toHaveCount(1)
  await rows.getByText('s1').click()
  await where.click()
  await expect(fields).toHaveValue('status')
  await expect(values).toBeFocused()
  await ops.selectOption('eq')
  await values.fill('s1')
  await form.getByText('添加条件').click()
  await fields.last().selectOption('id')
  await ops.last().selectOption('gt')
  await values.last().fill('95')
  await values.last().press('Enter')
  await expect(rows.locator('td.row-index')).toHaveText(['1', '2', '3'])
  await expect(rows.first().locator('td').nth(1)).toHaveText('97')
  await expect(form).toBeVisible()
  await form.getByLabel('匹配方式').selectOption('OR')
  await form.getByText('应用').click()
  await expect(rows).toHaveCount(54)
  await values.first().fill('未应用')
  await values.first().press('Escape')
  await expect(where).toBeFocused()
  await expect(where).toHaveAttribute('aria-expanded', 'false')
  await expect(where).toContainText('status = s1 OR id > 95')
  await where.click()
  await expect(values.first()).toHaveValue('s1')
  await form.getByTitle('移除条件').last().click()
  await expect(fields).toHaveCount(1)
  await form.getByText('清除筛选').click()
  await expect(rows).toHaveCount(100)
  await expect(values).toHaveValue('')
})

test('按此值筛选与 WHERE 同步，NULL 无需输入，应用时保留未提交的表格修改', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  await openWorkspace(page)
  await page.locator('.tab').first().click()
  const grid = page.locator('.grid-view:visible')
  const rows = grid.locator('tbody tr')
  const where = grid.getByRole('button', { name: /^WHERE/ })
  await rows.first().locator('td').last().click({ button: 'right' })
  await page.getByText('按此值筛选').click()
  await expect(where).toContainText('note IS NULL')
  await where.click()
  const form = grid.getByRole('form', { name: '筛选记录' })
  await expect(form.getByLabel('筛选字段')).toHaveValue('note')
  await expect(form.getByLabel('筛选值')).toHaveCount(0)
  await form.getByLabel('条件', { exact: true }).selectOption('notNull')
  await form.getByText('应用').click()
  await expect(rows).toHaveCount(0)
  await form.getByText('清除筛选').click()
  await expect(rows).toHaveCount(100)
  await edit(page, 0, 2, '123')
  await form.getByLabel('筛选值').fill('100')
  await form.getByText('应用').click()
  await expect(page.getByRole('status')).toContainText('请先提交或回滚')
  await expect(grid.locator('td.modified')).toHaveText('123')
  await expect(rows).toHaveCount(100)
  await form.getByText('添加条件').click()
  for (const control of await form.locator('select, input, button').all())
    await expect(control).toBeInViewport({ ratio: 1 })
})

test('数据库拒绝筛选值时保留原结果，可以直接改值重试', async ({ page }) => {
  await connectTestSession(
    page,
    (request) => {
      if (request.action === 'schemas') return [['sales']]
      if (request.action === 'objects') return [['orders', 'BASE TABLE']]
      if (request.action !== 'page') throw Error(request.action)
      const min = request.filter?.conditions[0].value
      if (min && !Number.isInteger(Number(min))) throw Error('无效的整数')
      return {
        columns: [{ name: 'id', ty: 'integer', pk: true }],
        rows: [1, 2, 3].filter((id) => id > Number(min ?? 0)).map((id) => [String(id)]),
      }
    },
    'postgres',
  )
  await page.locator('.tree-row').getByText('sales', { exact: true }).click()
  await page.locator('.tree-row').getByText('orders').click()
  const grid = page.locator('.grid-view:visible')
  const where = grid.getByRole('button', { name: /^WHERE/ })
  await where.click()
  await grid.getByLabel('条件', { exact: true }).selectOption('gt')
  const input = grid.getByLabel('筛选值')
  await input.fill('1')
  await input.press('Enter')
  await expect(grid.locator('tbody tr')).toHaveCount(2)
  await input.fill('abc')
  await input.press('Enter')
  await expect(grid.locator('.failure')).toContainText('无效的整数')
  await expect(grid.locator('tbody tr')).toHaveCount(2)
  await expect(where).toContainText('id > 1')
  await expect(input).toHaveValue('abc')
  await input.fill('2')
  await input.press('Enter')
  await expect(grid.locator('tbody tr')).toHaveCount(1)
  await expect(grid.locator('.failure')).toHaveCount(0)
})

test('同一批变更违反约束时完整回滚，保留待提交草稿', async ({ page }) => {
  await openWorkspace(page)
  await page.locator('.tree-row').getByText('codes', { exact: true }).click()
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
  await expect(page.locator('.grid-view:visible tbody tr').first()).toContainText('A')
})

test('工作区只统计真实配置，导入前可选择，敏感字段不会保存', async ({ page }) => {
  const home = page.locator('.home')
  await expect(home.locator('.stat strong')).toHaveText(['0', '0', '0'])
  await home.getByText('导入连接').click()
  const profileData = {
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
    profileData,
    profileData,
    { ...profileData, db_type: 'mysql', name: '订单', port: 3306 },
    { ...profileData, name: '内网', host: 'db.example', transport_layers: [{ type: 'ssh' }] },
    { ...profileData, db_type: 'redis' },
    { ...profileData, host: 'db.test', name: '忽略这个' },
  ]
  const chooser = page.locator('dialog input[type=file]')
  await chooser.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
  await expect(page.locator('dialog .failure')).toBeVisible()
  await chooser.setInputFiles({
    name: 'profileData.json',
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
  await page.reload()
  await expect(home.locator('.stat strong')).toHaveText(['2', '0', '2'])
  await expect(home.locator('.quick .entry')).toHaveCount(2)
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

test('首次启动只显示用户工作区，未连接时查询不会返回数据', async ({ page }) => {
  await expect(page.locator('.quick .entry,.tree-row.root,.saved-queries .entry,.tab')).toHaveCount(0)
  await page.locator('.toolbar').getByTitle('SQL 库 (⌘⇧L)').click()
  await expect(page.locator('.library .file')).toHaveCount(0)
  await expect(page.locator('.library')).toContainText('在查询页按 ⌘S 收藏 SQL')
  await page.locator('.toolbar').getByText('新建查询').click()
  const editor = page.getByLabel('SQL 编辑器')
  await expect(editor).toHaveText('')
  await editor.click()
  await page.keyboard.insertText('SELECT 1')
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByRole('status')).toContainText('请先连接并选择目标数据库')
  await expect(page.locator('.results')).toHaveCount(0)
  await page.locator('.toolbar').getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist')).toHaveCount(0)
})

test('旧连接退出后保留手动收藏，其他连接的历史和草稿不受影响', async ({ page }) => {
  await page.addInitScript(() => {
    const retired = {
      key: 'old',
      id: 'offline',
      db: 'main',
      schema: 'main',
      title: '旧连接',
      sql: 'SELECT 1',
    }
    const current = { ...retired, key: 'current', id: 'db-1', title: '工作记录' }
    localStorage.setItem('helios.history', JSON.stringify([retired, current]))
    localStorage.setItem('helios.recentIds', JSON.stringify([retired.id, current.id]))
    localStorage.setItem(
      'helios.library',
      JSON.stringify([{ ...retired, title: '我的查询', sql: 'SELECT 2' }, current]),
    )
    localStorage.setItem(
      'helios.workspace',
      JSON.stringify({
        current: retired.key,
        tabs: [
          { ...retired, type: 'query' },
          { ...current, type: 'query', sql: 'SELECT 3', dirty: true },
        ],
      }),
    )
  })
  await page.reload()
  await expect(page.locator('.tab')).toHaveCount(1)
  await expect(page.getByLabel('SQL 编辑器')).toHaveText('SELECT 3')
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist')).toHaveCount(1)
  await expect(page.locator('.hist')).toContainText('工作记录')
  const stored = await page.evaluate(() =>
    ['history', 'recentIds', 'library'].map((k) => JSON.parse(localStorage.getItem('helios.' + k)!)),
  )
  expect(stored[0]).toHaveLength(1)
  expect(stored[0][0]).toMatchObject({ id: 'db-1', db: 'main', sql: 'SELECT 1' })
  expect(stored[1]).toEqual(['db-1'])
  expect(stored[2]).toMatchObject([
    { id: '', db: '', schema: '', title: '我的查询', sql: 'SELECT 2' },
    stored[0][0],
  ])
  await page.getByTitle('SQL 库 (⌘⇧L)', { exact: true }).click()
  await page.locator('.saved').getByText('我的查询.sql').click()
  await expect(page.locator('.cm-content:visible')).toHaveText('SELECT 2')
  await expect(page.locator('.query:visible .picker').first()).toContainText('选择连接')
  await expect(page.locator('.results')).toHaveCount(0)
})
