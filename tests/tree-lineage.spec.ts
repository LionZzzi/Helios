import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

async function analyzeFromTree(page: Page, name: string) {
  await page.locator('.tree').getByText(name, { exact: true }).click({ button: 'right' })
  await page.locator('.db-menu').getByText('分析血缘', { exact: true }).click()
  const area = page.getByRole('region', { name: '血缘工作区' })
  await area.getByRole('button', { name: '字段血缘' }).click()
  return { area, canvas: area.getByLabel('血缘画布') }
}

test('从对象树分析 PostgreSQL 视图，自动展开星号并按定义追踪改名字段', async ({ page }) => {
  const actions: string[] = []
  const view = { schema: 'inventory', name: 'v_low_stock' }
  const source = { schema: 'inventory', name: 'suppliers' }
  await connectTestSession(
    page,
    (request) => {
      if (request.action === 'schemas') return [['public'], ['inventory']]
      if (request.action === 'objects') return [[view.name, 'VIEW']]
      actions.push(request.action)
      if (request.action === 'viewDefinition' && request.table.name === view.name)
        return 'SELECT s.id, s.name AS supplier FROM inventory.suppliers s WHERE s.active'
      if (request.action !== 'lineageMetadata' || request.table.schema !== view.schema)
        throw Error('意外请求')
      if (request.table.name === view.name)
        return {
          kind: 'view',
          columns: [
            { name: 'id', ty: 'int' },
            { name: 'supplier', ty: 'text' },
          ],
          dependencies: [source],
        }
      if (request.table.name === source.name)
        return {
          kind: 'table',
          columns: [
            { name: 'id', ty: 'int' },
            { name: 'name', ty: 'text' },
            { name: 'active', ty: 'boolean' },
          ],
          dependencies: [],
        }
      throw Error('对象错误')
    },
    'postgres',
  )
  await page.locator('.tree').getByText('inventory', { exact: true }).click()
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, view.name)
  await expect(area.getByLabel('血缘 SQL')).toHaveText('SELECT * FROM "inventory"."v_low_stock"')
  await expect(canvas.locator('.wire.database')).toHaveCount(4)
  await expect(canvas).not.toContainText('未展开')
  await expect(area.getByLabel('解析视图定义')).toBeChecked()
  await expect(canvas.getByRole('button', { name: 'inventory.v_low_stock', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(area.getByLabel('血缘详情').getByText('WHERE · inventory.suppliers.active')).toHaveCount(1)
  await area.getByRole('button', { name: '表级血缘' }).click()
  await expect(canvas.getByRole('button', { name: '查询结果', exact: true })).toContainText('2 个字段')
  await area.getByRole('button', { name: '字段血缘' }).click()
  await canvas.getByRole('button', { name: '字段 查询结果.supplier' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['name', 'supplier', 'supplier'])
  await area.getByRole('button', { name: '仅看静态' }).click()
  await expect(canvas.locator('.wire')).toHaveCount(0)
  await expect(area).toContainText('点击「显示补充」')
  await area.getByRole('button', { name: '显示补充' }).click()
  await expect(canvas.locator('.wire')).toHaveCount(4)
  await area.getByRole('button', { name: '静态分析', exact: true }).click()
  await expect(canvas.getByRole('button', { name: '字段 查询结果.*' })).toContainText('未展开')
  await expect(area.getByRole('button', { name: '显示补充' })).toHaveCount(0)
  expect(actions).toEqual(['lineageMetadata', 'viewDefinition', 'lineageMetadata'])
})

test('从对象树分析 MySQL 表只读取字段元数据', async ({ page }) => {
  const actions: string[] = []
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['orders', 'BASE TABLE']]
    actions.push(request.action)
    if (request.action === 'lineageMetadata' && request.table.schema === 'main')
      return { kind: 'table', columns: [{ name: 'id', ty: 'int' }], dependencies: [] }
    throw Error('意外请求')
  })
  const { canvas } = await analyzeFromTree(page, 'orders')
  await expect(canvas.getByRole('button', { name: '字段 查询结果.id' })).toBeVisible()
  await expect(canvas.locator('.wire.database')).toHaveCount(1)
  expect(actions).toEqual(['lineageMetadata'])
})

test('视图定义不可见仍展开已知列，不按同名猜测上游字段', async ({ page }) => {
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['paid_orders', 'VIEW']]
    if (request.action === 'viewDefinition') return null
    if (request.action !== 'lineageMetadata') throw Error('意外请求')
    const view = request.table.name === 'paid_orders'
    return {
      kind: view ? 'view' : 'table',
      columns: [{ name: 'id', ty: 'int' }],
      dependencies: view ? [{ schema: 'main', name: 'orders' }] : [],
    }
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, 'paid_orders')
  await expect(area).toContainText('视图定义不可见')
  await expect(canvas.locator('.wire')).toHaveCount(1)
  await canvas.getByRole('button', { name: '字段 查询结果.id' }).click()
  await expect(canvas.getByRole('button', { name: '字段 main.orders.id' })).not.toHaveClass(/linked/)
})

test('字段清单不可读时解释未展开原因，保留静态关系供核对', async ({ page }) => {
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['restricted', 'BASE TABLE']]
    if (request.action === 'lineageMetadata') throw Error('无权查看字段')
    throw Error('意外请求')
  })
  const { area, canvas } = await analyzeFromTree(page, 'restricted')
  await expect(area).toContainText('无权查看字段')
  await expect(area).toContainText('未能展开 *，请检查对象和读取权限')
  await expect(canvas.locator('.wire')).toHaveCount(0)
  await area.getByRole('button', { name: '表级血缘' }).click()
  await expect(canvas.locator('.wire')).toHaveCount(1)
})

test('更改 SQL 后取消来自对象树的补充请求，迟到的字段不会覆盖新分析', async ({ page }) => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const actions: string[] = []
  await connectTestSession(page, async (request) => {
    if (request.action === 'objects') return [['orders', 'BASE TABLE']]
    actions.push(request.action)
    await pending
    return { kind: 'table', columns: [{ name: 'old_column', ty: 'int' }], dependencies: [] }
  })
  const { area, canvas } = await analyzeFromTree(page, 'orders')
  await expect(area).toContainText('正在读取字段')
  const editor = area.getByLabel('血缘 SQL')
  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('SELECT item FROM products')
  await editor.press('Meta+Enter')
  finish()
  await expect(canvas.getByRole('button', { name: '字段 查询结果.item' })).toBeVisible()
  await expect(canvas).not.toContainText('old_column')
  await expect(area.getByRole('button', { name: '显示补充' })).toHaveCount(0)
  expect(actions).toEqual(['lineageMetadata'])
})

test('元数据展开后小窗口自动折叠，专注看图时恢复字段并保留手动折叠', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const columns = Array.from({ length: 18 }, (_, i) => ({ name: 'col_' + i, ty: 'int' }))
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['products', 'BASE TABLE']]
    if (request.action === 'lineageMetadata') return { kind: 'table', columns, dependencies: [] }
    throw Error('意外请求')
  })
  const { area, canvas } = await analyzeFromTree(page, 'products')
  const compact = canvas.getByRole('button', { name: '折叠字段' })
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
  await area.getByRole('button', { name: '专注看图' }).click()
  await expect(canvas.locator('.wire.database')).toHaveCount(18)
  await compact.click()
  const scene = canvas.locator('.scene')
  const before = (await scene.boundingBox())!
  await page.setViewportSize({ width: 1440, height: 950 })
  await expect.poll(async () => (await scene.boundingBox())!.x).toBeGreaterThan(before.x)
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
})
