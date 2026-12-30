import { expect, test, type Page } from '@playwright/test'
import { openLineage } from './lineage-input'

const branches = `WITH line_items AS (SELECT price * qty AS cost FROM items),
  totals AS (SELECT SUM(cost) AS total FROM line_items),
  fees AS (SELECT SUM(fee) AS charge FROM payments)
  SELECT t.total, f.charge FROM totals t CROSS JOIN fees f`

function workspace(page: Page) {
  const canvas = page.getByRole('region', { name: '血缘画布' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const card = (name: string) => canvas.getByRole('button', { name, exact: true })
  return { button, canvas, card, details: page.getByLabel('血缘详情') }
}

test.afterEach(async ({ page }) => {
  expect(await page.pageErrors()).toEqual([])
})

test('表级隐藏多层 CTE 后可按路径展开，重新分析只沿用全局偏好', async ({ page }) => {
  await openLineage(page, branches)
  const { button, canvas, card } = workspace(page)
  await expect(card('totals')).toBeVisible()
  await button('隐藏 CTE').click()
  for (const name of ['line_items', 'totals', 'fees']) await expect(card(name)).toHaveCount(0)
  for (const name of ['items', 'payments', '查询结果']) await expect(card(name)).toBeVisible()
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await canvas.getByText('经 2 个 CTE', { exact: true }).click()
  await expect(card('line_items')).toBeVisible()
  await expect(card('totals')).toBeVisible()
  await expect(card('fees')).toHaveCount(0)
  await expect(canvas.getByText('经 1 个 CTE')).toBeVisible()
  await openLineage(page, branches)
  await expect(card('totals')).toHaveCount(0)
  await button('展开 CTE').click()
  await expect(card('fees')).toBeVisible()
  await expect(card('totals')).toBeVisible()
  await openLineage(page, 'SELECT id FROM t')
  await expect(button('隐藏 CTE')).toHaveCount(0)
  await expect(button('展开 CTE')).toHaveCount(0)
})

test('隐藏后按实际字段连接并高亮，定位 CTE 或查看沿途表达式仍能看见中间计算', async ({ page }) => {
  await openLineage(page)
  const { button, canvas, card, details } = workspace(page)
  await button('字段血缘').click()
  await card('字段 查询结果.revenue').click()
  await button('隐藏 CTE').click()
  await expect(card('sales')).toHaveCount(0)
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await expect(canvas.locator('.wire.adjacent.route')).toHaveCount(1)
  await expect(canvas.getByText('经 1 个 CTE')).toHaveCount(1)
  await expect(card('字段 查询结果.revenue')).toHaveAttribute('aria-pressed', 'true')
  await expect(details.locator('tr.highlight')).toContainText('sales.total')
  await button('只看相关').click()
  await expect(canvas.locator('.field-row')).toHaveText(['amount', 'revenue'])
  await expect(canvas.locator('.wire.adjacent.route')).toHaveCount(1)
  await button('沿途表达式').click()
  await expect(page.getByRole('dialog')).toContainText('SUM')
  await button('查看 sales.total').click()
  await expect(card('字段 sales.total')).toBeFocused()
  await expect(canvas.locator('.wire.adjacent.route')).toHaveCount(2)
  await button('后退').click()
  await expect(card('字段 查询结果.revenue')).toBeFocused()
})

test('隐藏选中的 CTE 时转到可见下游，直接跳转和层数限制仍能定位', async ({ page }) => {
  await openLineage(page)
  const { button, card, canvas } = workspace(page)
  await card('sales').click()
  await page.getByLabel('图谱层数').selectOption('1')
  await button('隐藏 CTE').click()
  await expect(card('查询结果')).toHaveAttribute('aria-pressed', 'true')
  await expect(card('paid_orders')).toBeVisible()
  await canvas.getByText('经 1 个 CTE').click()
  await expect(card('sales')).toBeVisible()
  await expect(card('paid_orders')).toBeVisible()
  await button('字段血缘').click()
  await card('字段 sales.total').click()
  await button('只看相关').click()
  await button('隐藏 CTE').click()
  await expect(card('字段 查询结果.revenue')).toHaveAttribute('aria-pressed', 'true')
  await expect(card('sales')).toHaveCount(0)
  await button('直接上游 1 个字段').click()
  await expect(card('字段 sales.total')).toBeFocused()
})

test('详情保留隐藏步骤的聚合与过滤，按选中字段区分分支和影响条件', async ({ page }) => {
  await openLineage(
    page,
    `WITH prepared AS (
    SELECT customer_id, price * qty AS cost, tax FROM orders WHERE paid = 1
  ), totals AS (
    SELECT SUM(cost) AS total, SUM(tax) AS taxes FROM prepared GROUP BY customer_id
  ) SELECT total AS revenue, taxes FROM totals`,
  )
  const { button, card, canvas, details } = workspace(page)
  await button('隐藏 CTE').click()
  const steps = details.getByRole('group', { name: '隐藏的 CTE' })
  await expect(steps).toContainText('SUM')
  await expect(steps).toContainText('WHERE · orders.paid')
  await button('字段血缘').click()
  await card('字段 查询结果.revenue').click()
  await expect(steps).toContainText(/price.*\*.*qty/)
  await expect(steps).toContainText('GROUP BY · prepared.customer_id')
  await expect(steps).toContainText('WHERE · orders.paid')
  await expect(steps).not.toContainText('taxes')
  await expect(canvas.locator('.wire')).toHaveCount(3)
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(2)
  await expect(canvas.getByText('经 2 个 CTE')).toHaveCount(1)
  await button('影响条件').click()
  await expect(canvas.locator('.wire:not(.conditional)')).toHaveCount(3)
  await expect(canvas.locator('.wire.conditional.adjacent').first()).toBeVisible()
  await steps.getByRole('button', { name: '定位 CTE totals' }).click()
  await expect(card('totals')).toBeVisible()
  await expect(card('prepared')).toHaveCount(0)
})

test('共用来源的两条路径可分别展开，横向和纵向的入口互不遮挡', async ({ page }) => {
  await openLineage(
    page,
    `WITH gross AS (SELECT amount AS base FROM orders),
    net AS (SELECT amount * 0.8 AS actual FROM orders)
    SELECT g.base, n.actual FROM gross g CROSS JOIN net n`,
  )
  const { button, card, canvas } = workspace(page)
  await button('隐藏 CTE').click()
  const paths = canvas.getByText('经 1 个 CTE', { exact: true })
  for (const mode of ['表级血缘', '字段血缘']) {
    await button(mode).click()
    await expect(paths).toHaveCount(2)
    for (const layout of ['纵向布局', '横向布局']) {
      const a = (await paths.nth(0).boundingBox())!
      const b = (await paths.nth(1).boundingBox())!
      expect(Math.abs(a.y - b.y) >= a.height || Math.abs(a.x - b.x) >= a.width).toBeTruthy()
      await button(layout).click()
    }
  }
  await card('字段 查询结果.actual').click()
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(1)
  await button('折叠字段').click()
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(1)
  await button('折叠字段').click()
  await canvas.getByRole('button', { name: /展开.*gross/ }).click()
  await expect(card('gross')).toBeVisible()
  await expect(card('net')).toHaveCount(0)
  await expect(paths).toHaveCount(1)
  await button('重新隐藏 CTE').click()
  await expect(paths).toHaveCount(2)
})

test('手动折叠字段与隐藏 CTE 相互独立，搜索仍可定位隐藏字段', async ({ page }) => {
  await openLineage(page, undefined, true)
  const { button, canvas, card } = workspace(page)
  await button('补充元数据').click()
  await expect(button('仅看静态')).toBeVisible()
  await button('字段血缘').click()
  await button('折叠字段').click()
  await button('隐藏 CTE').click()
  await expect(button('折叠字段')).toHaveAttribute('aria-pressed', 'true')
  await expect(card('sales')).toHaveCount(0)
  await expect(canvas.getByText('经 1 个 CTE')).toBeVisible()
  await button('搜索字段').click()
  await page.getByRole('option', { name: 'sales.total' }).click()
  await expect(card('sales')).toHaveAttribute('aria-pressed', 'true')
  await button('折叠字段').click()
  await expect(card('字段 sales.total')).toHaveAttribute('aria-pressed', 'true')
  for (const width of [880, 1312, 1536]) {
    await page.setViewportSize({ width, height: 784 })
    const toggle = (await button('隐藏 CTE').boundingBox())!
    const steps = (await button('沿途表达式').boundingBox())!
    expect(Math.abs(toggle.y - steps.y)).toBeLessThan(3)
  }
})

test('不推断常量和行数的值来源，目录核实失败的路径保持未核实', async ({ page }) => {
  await openLineage(
    page,
    `WITH stats AS (
    SELECT SUM(amunt) AS bad, COUNT(*) AS n, 42 AS fixed FROM orders
  ) SELECT bad, n, fixed FROM stats`,
    true,
  )
  const { button, canvas, card, details } = workspace(page)
  await button('字段血缘').click()
  await button('隐藏 CTE').click()
  await expect(canvas.locator('.wire')).toHaveCount(1)
  await button('补充元数据').click()
  await expect(button('仅看静态')).toBeVisible()
  await expect(canvas.locator('.wire.uncertain')).toHaveCount(1)
  await card('字段 查询结果.bad').click()
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(0)
  await card('字段 查询结果.n').click()
  await expect(details.getByRole('group', { name: '隐藏的 CTE' })).toContainText('行数统计')
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(0)
  await button('仅看静态').click()
  await expect(card('stats')).toHaveCount(0)
  await expect(canvas.locator('.wire.uncertain')).toHaveCount(0)
})

test('分叉后汇合的 CTE 保留各自的路径，展开其中一条不会带出另一条', async ({ page }) => {
  await openLineage(
    page,
    `WITH base AS (SELECT amount FROM orders),
    gross AS (SELECT amount AS x FROM base),
    net AS (SELECT amount * 0.8 AS y FROM base),
    merged AS (SELECT g.x, n.y FROM gross g CROSS JOIN net n)
    SELECT x, y FROM merged`,
  )
  const { button, card, canvas } = workspace(page)
  await button('隐藏 CTE').click()
  await expect(canvas.getByText('经 3 个 CTE')).toHaveCount(2)
  await canvas.getByRole('button', { name: /展开.*gross/ }).click()
  for (const name of ['base', 'gross', 'merged']) await expect(card(name)).toBeVisible()
  await expect(card('net')).toHaveCount(0)
  await expect(canvas.getByText('经 1 个 CTE')).toBeVisible()
})
