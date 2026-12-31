import { test, expect, type Page } from '@playwright/test'
import { connectTestSession } from './session'
import type { Kind } from '../src/types'

async function editor(page: Page, kind: Kind) {
  await connectTestSession(
    page,
    (request) => {
      switch (request.action) {
        case 'schemas':
          return [['public'], ['sales']]
        case 'objects':
          return [
            ['orders', 'BASE TABLE'],
            ['customers', 'BASE TABLE'],
          ]
        case 'joinKeys':
          const schema = kind === 'mysql' ? 'main' : 'public'
          return [[schema, 'orders', 'orders_customer_fk', 'customer_id', schema, 'customers', 'id']]
        case 'catalog':
          if (request.schema === 'sales') return [['orders', 'sales_id', 'integer', null, null]]
          const current = kind === 'mysql' ? 'main' : 'public'
          return [
            ['orders', 'order_no', 'int', '订单号', '订单', current],
            ['orders', 'customer_id', 'int', '客户编号', null],
            ['customers', 'id', 'int', null, '客户'],
            ['customers', 'full_name', 'text', '姓名', null],
          ]
        default:
          throw Error('不应执行 ' + request.action)
      }
    },
    kind,
  )
  await page.getByRole('banner').getByText('新建查询').click()
  const cm = page.locator('.query:visible .cm-content')
  await cm.click()
  const labels = page.locator('.cm-tooltip-autocomplete:visible .cm-completionLabel')
  return { cm, labels }
}

for (const kind of ['mysql', 'postgres'] as const) {
  test(kind + ' FROM 后按空格只提示表和命名空间，输入前缀缩小范围并用 Tab 插入', async ({ page }) => {
    const { cm, labels } = await editor(page, kind)
    await page.keyboard.type('SELECT * FROM ')
    await expect(labels).toContainText(['customers', 'orders'])
    await expect(labels.filter({ hasText: 'SELECT' })).toHaveCount(0)
    await page.keyboard.type('ord')
    await expect(labels).toHaveText(['orders'])
    await page.keyboard.press('Tab')
    await expect(cm).toHaveText('SELECT * FROM orders')
  })
}

test('从 PostgreSQL 外键补全整条条件，切换模式后候选和执行目标一致', async ({ page }) => {
  const { cm, labels } = await editor(page, 'postgres')
  const statement = 'SELECT * FROM orders o JOIN customers c ON '
  await page.keyboard.insertText(statement.trimEnd())
  await page.keyboard.press('Space')
  await expect(labels.first()).toHaveText('o.customer_id = c.id')
  await expect(page.locator('.cm-tooltip-autocomplete li').first()).toContainText(
    '外键 · orders_customer_fk',
  )
  await page.keyboard.press('Enter')
  await expect(cm).toHaveText(statement + 'o.customer_id = c.id')
  await page.getByLabel('选择模式').selectOption('sales')
  await cm.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT * FROM orders WHERE')
  await page.keyboard.press('Space')
  await expect(labels).toHaveText(['sales_id'])
  await page.keyboard.press('Escape')
  await expect(labels).toHaveCount(0)
  await page.keyboard.press('Control+Space')
  await expect(labels.first()).toHaveText('sales_id')
  await expect(page.pageErrors()).resolves.toEqual([])
})

test('插入函数后光标停在括号内，带括号的函数不插入两次', async ({ page }) => {
  const { cm, labels } = await editor(page, 'mysql')
  await page.keyboard.type('SELECT ifnul')
  await expect(labels.first()).toHaveText('IFNULL')
  await page.keyboard.press('Tab')
  await page.keyboard.type('amount, 0')
  await expect(cm).toHaveText('SELECT IFNULL(amount, 0)')
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT coun(id)')
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Control+Space')
  await expect(labels.first()).toHaveText('COUNT')
  await page.keyboard.press('Enter')
  await expect(cm).toHaveText('SELECT COUNT(id)')
})

test('旧模式元数据迟到不会覆盖新模式，切换和补全不运行用户 SQL', async ({ page }) => {
  let started!: () => void, release!: () => void
  const reading = new Promise<void>((resolve) => {
    started = resolve
  })
  const paused = new Promise<void>((resolve) => {
    release = resolve
  })
  const executed: string[] = []
  await connectTestSession(
    page,
    async (request) => {
      if (request.action === 'schemas') return [['public'], ['sales']]
      if (request.action === 'objects') return []
      if (request.action === 'query') executed.push(request.sql)
      if (request.action === 'catalog') {
        if (request.schema === 'sales') return [['orders', 'sales_no', 'integer', null, null]]
        started()
        await paused
        return [['orders', 'public_no', 'integer', null, null]]
      }
      return []
    },
    'postgres',
  )
  await page.getByRole('banner').getByText('新建查询').click()
  const cm = page.locator('.query:visible .cm-content')
  const labels = page.locator('.cm-tooltip-autocomplete:visible .cm-completionLabel')
  await cm.click()
  await page.keyboard.insertText('SELECT * FROM orders WHERE')
  await page.keyboard.press('Space')
  await reading
  await page.getByLabel('选择模式').selectOption('sales')
  await cm.click()
  await page.keyboard.press('Meta+ArrowRight')
  await page.keyboard.press('Space')
  await expect(labels).toHaveText(['sales_no'])
  release()
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await page.keyboard.press('Tab')
  await expect(cm).toContainText('sales_no')
  expect(executed).toEqual([])
  expect(await page.pageErrors()).toEqual([])
})

test('未连接时临时表仅在当前查询页可联想', async ({ page }) => {
  await page.goto('/')
  const create = page.getByRole('banner').getByText('新建查询')
  const labels = page.locator('.cm-tooltip-autocomplete:visible .cm-completionLabel')
  await create.click()
  const cm = page.locator('.query:visible .cm-content')
  await cm.click()
  await page.keyboard.insertText('CREATE TABLE draft (order_id int); SELECT * FROM draft d WHERE d')
  await page.keyboard.type('.')
  await expect(labels).toHaveText(['order_id'])
  await create.click()
  await cm.click()
  await page.keyboard.insertText('CREATE TABLE draft_new (item_code int); SELECT * FROM')
  await page.keyboard.press('Space')
  await expect(labels).toHaveText(['draft_new'])
  expect(await page.pageErrors()).toEqual([])
})
