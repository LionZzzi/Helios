import { test, expect, type Page } from '@playwright/test'
import type { Kind, Request } from '../src/types'
import { connectTestSession } from './session'

type Query = Extract<Request, { action: 'query' }>
async function setup(page: Page, sql: string, kind: Kind = 'mysql') {
  const queries: Query[] = []
  await connectTestSession(
    page,
    (request) => {
      if (request.action !== 'query') return []
      queries.push(request)
      return { sets: [{ columns: [{ name: 'id', ty: 'INT' }], rows: [['42']], affected: 0 }] }
    },
    kind,
  )
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText(sql)
  return queries
}

const execute = (page: Page) => page.getByTitle('运行选中内容或当前语句', { exact: false }).click()
const dialog = (page: Page) => page.getByRole('dialog', { name: '执行参数' })

test('查询页合并同名项，匿名参数按位置输入，发送原始 SQL 和独立值', async ({ page }) => {
  const sql = "SELECT :id, :id, ?, ?, ':ignore', /* :skip */ '中文😀', `?`"
  const queries = await setup(page, sql)
  await execute(page)
  const form = dialog(page)
  await expect(form).toBeVisible()
  await expect(form.getByRole('textbox')).toHaveCount(3)
  await form.getByLabel(':id 的值').fill('42')
  await form.getByLabel('?1 的值').fill("O'Reilly")
  await form.getByLabel('?2 设为 NULL').check()
  await expect(form.getByLabel('SQL 预览')).toContainText("SELECT 42, 42, 'O''Reilly', NULL")
  await form.getByRole('button', { name: '执行', exact: true }).click()
  await expect.poll(() => queries.length).toBe(1)
  expect(queries[0]).toMatchObject({
    sql,
    parameters: [
      { name: ':id', kind: 'integer', value: '42', positions: [7, 12] },
      { name: '?1', kind: 'text', value: "O'Reilly" },
      { name: '?2', value: null },
    ],
  })
})

test('当前查询页可启用其他命名规则，空串可显式选择', async ({ page }) => {
  const sql = 'SELECT ${city}, [$day], ${city}'
  const queries = await setup(page, sql)
  await page.getByTitle('SQL 参数设置').click()
  await page.getByLabel('${name}', { exact: false }).check()
  await page.getByLabel('[$name]', { exact: false }).check()
  await page.getByRole('button', { name: '完成' }).click()
  await execute(page)
  const form = dialog(page)
  await expect(form.getByRole('textbox')).toHaveCount(2)
  await form.getByRole('button', { name: '${city} 设为空串' }).click()
  await form.getByLabel('[$day] 的值').fill('002')
  await form.getByRole('button', { name: '执行', exact: true }).click()
  await expect.poll(() => queries.length).toBe(1)
  expect(queries[0].parameters).toMatchObject([
    { name: '${city}', value: '', kind: 'text' },
    { name: '[$day]', value: '002', kind: 'text' },
  ])
})

test('PostgreSQL 按编号复用，跳过类型转换、JSON 运算符、引号和注释', async ({ page }) => {
  const sql = `SELECT $2::int, $1, $2, '{"n":1}'::jsonb ? 'n', $$ :ignored $3 $$,
  $tag$:other$tag$, "col:id", ':id', /* $5 /* $6 */ */ 7 -- $4`
  const queries = await setup(page, sql, 'postgres')
  await page.getByTitle('执行全部 SQL').click()
  const form = dialog(page)
  await expect(form.getByRole('textbox')).toHaveCount(2)
  await form.getByLabel('$1 的值').fill('private-customer')
  await form.getByLabel('$2 的值').fill('9007199254740993')
  await form.getByRole('button', { name: '执行', exact: true }).click()
  await expect.poll(() => queries.length).toBe(1)
  expect(queries[0].parameters).toMatchObject([
    { name: '$1', value: 'private-customer', kind: 'text' },
    { name: '$2', value: '9007199254740993', kind: 'integer', positions: [7, 20] },
  ])
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist code')).toContainText('$2::int')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private-customer')
})

test('只处理当前语句，取消不清空结果，未填或无效值不能提交，多句带参不执行', async ({ page }) => {
  const sql = 'SELECT 1; SELECT :id'
  const queries = await setup(page, sql)
  const editor = page.getByLabel('SQL 编辑器')
  await editor.press('Home')
  await page.keyboard.press('Meta+ArrowLeft')
  await execute(page)
  await expect.poll(() => queries.length).toBe(1)
  await editor.press('Meta+ArrowRight')
  await execute(page)
  const form = dialog(page)
  await form.getByRole('button', { name: '执行', exact: true }).click()
  await expect(form.getByText(/请填值/)).toBeVisible()
  await form.getByLabel(':id 的类型').selectOption('integer')
  await form.getByLabel(':id 的值').fill('9.2')
  await expect(form.getByText(/64 位/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(form).not.toBeVisible()
  await expect(page.getByText('42', { exact: true })).toBeVisible()
  await page.getByTitle('执行全部 SQL').click()
  await expect(page.getByText(/带参数的查询一次只能执行一条/)).toBeVisible()
  expect(queries).toHaveLength(1)
})

test('命名参数不可与 PostgreSQL 编号混用，未启用编号时也不能把 $1 错绑到同名参数', async ({ page }) => {
  const queries = await setup(page, 'SELECT :n, $1', 'postgres')
  await page.getByTitle('SQL 参数设置').click()
  await page.getByLabel('$1', { exact: false }).uncheck()
  await page.getByRole('button', { name: '完成' }).click()
  await execute(page)
  await expect(page.getByText(/请勿混用/)).toBeVisible()
  expect(queries).toHaveLength(0)
})

test('写入先输入值再确认，取消不执行，失败历史只存模板和脱敏提示', async ({ page }) => {
  const sql = 'UPDATE orders SET note = :note WHERE id = :id'
  const seen: Request[] = []
  await connectTestSession(page, (request) => {
    if (request.action !== 'query') return []
    seen.push(request)
    throw Error('列 note 无法接收 private-value')
  })
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText(sql)
  for (const confirm of [false, true]) {
    await execute(page)
    const form = dialog(page)
    await form.getByLabel(':note 的值').fill('private-value')
    await form.getByLabel(':id 的值').fill('17')
    await form.getByRole('button', { name: '下一步' }).click()
    await expect(page.getByRole('dialog')).toContainText(sql)
    expect(seen).toHaveLength(0)
    await page.getByRole('button', { name: confirm ? '确认执行' : '取消', exact: true }).click()
  }
  await expect(page.locator('.query-error')).toContainText('private-value')
  await page.getByTitle('执行历史 (⌘⇧H)').click()
  await expect(page.locator('.hist')).toHaveAttribute('title', '带参数的 SQL 执行失败')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private-value')
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ confirmed: true, sql })
})

test('格式化 MySQL 不改变命名和位置参数，选中子查询仅询问选区内的值', async ({ page }) => {
  const queries = await setup(page, 'select :outside, (select :inside) as nested, ? as next_id')
  await page.getByTitle('格式化 SQL').click()
  const editor = page.getByLabel('SQL 编辑器')
  await expect(editor).toContainText('SELECT')
  await expect(editor).toContainText(':inside')
  await expect(editor).toContainText('?')
  await editor.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT :outside; SELECT :inside')
  await page.keyboard.press('Meta+ArrowRight')
  for (let i = 0; i < 'SELECT :inside'.length; i++) await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Meta+Enter')
  await expect(dialog(page).getByRole('textbox')).toHaveCount(1)
  await dialog(page).getByLabel(':inside 的值').fill('5')
  await page.keyboard.press('Enter')
  await expect.poll(() => queries.length).toBe(1)
  expect(queries[0].sql).toBe('SELECT :inside')
})
