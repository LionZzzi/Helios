import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

async function analyzeFromTree(page: Page, name: string) {
  await page.locator('.tree').getByText(name, { exact: true }).click({ button: 'right' })
  await page.locator('.db-menu').getByText('分析血缘', { exact: true }).click()
  const area = page.getByRole('region', { name: '血缘工作区' })
  await area.getByRole('button', { name: '字段血缘' }).click()
  return { area, canvas: area.getByLabel('血缘画布') }
}

test('从对象树分析 PostgreSQL 视图，按定义追踪改名字段并保留可编辑的静态血缘', async ({ page }) => {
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
  const editor = area.getByLabel('血缘 SQL')
  await expect(editor).toContainText('CREATE VIEW "inventory"."v_low_stock" AS')
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await expect(canvas).not.toContainText('未展开')
  await expect(area.getByLabel('解析视图定义')).toBeChecked()
  await expect(canvas.getByRole('button', { name: 'inventory.v_low_stock', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(area.getByLabel('血缘详情').getByText(/WHERE · inventory.suppliers.active/)).toHaveCount(1)
  await area.getByRole('button', { name: '表级血缘' }).click()
  await expect(canvas.getByRole('button', { name: '查询结果', exact: true })).toHaveCount(0)
  await expect(canvas.locator('.wire')).toHaveCount(1)
  await area.getByRole('button', { name: '字段血缘' }).click()
  await canvas.getByRole('button', { name: '字段 inventory.v_low_stock.supplier' }).click()
  await expect(editor.locator('.lineage-mark')).toHaveText('s.name AS supplier')
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['name', 'supplier'])
  await area.getByRole('button', { name: '仅看静态' }).click()
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['name', 'supplier'])
  await area.getByRole('button', { name: '显示补充' }).click()
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await area.getByRole('button', { name: '静态分析', exact: true }).click()
  await expect(canvas.getByRole('button', { name: '字段 inventory.v_low_stock.supplier' })).toBeVisible()
  await expect(area.getByRole('button', { name: '显示补充' })).toHaveCount(0)
  expect(actions).toEqual(['lineageMetadata', 'viewDefinition', 'lineageMetadata'])
})

test('对象树和手动补充同一份 CREATE VIEW 都保留 CTE、上游视图和字段路径', async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 900 })
  const body = `WITH monthly AS (
    SELECT SUM(order_total) AS total_sales FROM analytics.order_summary
  ), compared AS (
    SELECT total_sales, LAG(total_sales) OVER () AS previous_month_sales FROM monthly
  )
  SELECT total_sales - previous_month_sales AS growth FROM compared`
  const queries: string[] = []
  await connectTestSession(
    page,
    (request) => {
      if (request.action === 'schemas') return [['analytics']]
      if (request.action === 'objects') return [['monthly_sales', 'VIEW']]
      if (request.action !== 'lineageMetadata' && request.action !== 'viewDefinition')
        throw Error('意外请求')
      const { schema, name } = request.table
      queries.push(request.action + ' ' + schema + '.' + name)
      if (request.action === 'viewDefinition')
        return name === 'monthly_sales' ? body : 'SELECT amount AS order_total FROM sales.orders'
      if (name === 'monthly_sales')
        return {
          kind: 'view',
          columns: [{ name: 'growth', ty: 'numeric' }],
          dependencies: [{ schema, name: 'order_summary' }],
        }
      if (name === 'order_summary')
        return {
          kind: 'view',
          columns: [{ name: 'order_total', ty: 'numeric' }],
          dependencies: [{ schema: 'sales', name: 'orders' }],
        }
      return { kind: 'table', columns: [{ name: 'amount', ty: 'numeric' }], dependencies: [] }
    },
    'postgres',
  )
  await page.locator('.tree').getByText('analytics', { exact: true }).click()
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, 'monthly_sales')
  const button = (name: string) => area.getByRole('button', { name, exact: true })
  async function checkGraph() {
    await expect(button('仅看静态')).toBeVisible()
    await expect(button('analytics.monthly_sales')).toHaveAttribute('aria-pressed', 'true')
    await expect(button('查询结果')).toHaveCount(0)
    await expect(canvas.locator('.wire')).toHaveCount(6)
    await button('字段 analytics.monthly_sales.growth').click()
    await expect(canvas.locator('.field-row.linked code')).toHaveText([
      'amount',
      'order_total',
      'total_sales',
      'total_sales',
      'previous_month_sales',
      'growth',
    ])
    await button('表级血缘').click()
    await expect(canvas.locator('.wire')).toHaveCount(4)
    await expect(canvas.locator('.card')).toHaveCount(5)
    await button('字段血缘').click()
  }
  await checkGraph()
  expect(queries).toEqual([
    'lineageMetadata analytics.monthly_sales',
    'viewDefinition analytics.monthly_sales',
    'lineageMetadata analytics.order_summary',
    'viewDefinition analytics.order_summary',
    'lineageMetadata sales.orders',
  ])
  await button('仅看静态').click()
  await expect(button('monthly')).toBeVisible()
  await expect(button('compared')).toBeVisible()
  await expect(button('sales.orders')).toHaveCount(0)
  const editor = area.getByLabel('血缘 SQL')
  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('CREATE VIEW "analytics"."monthly_sales" AS\n' + body)
  await editor.press('Meta+Enter')
  await button('补充元数据').click()
  await checkGraph()
})

test('MySQL 视图保留 CTE 并展开星号，手写 SELECT 仍以查询结果为终点', async ({ page }) => {
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['summary', 'VIEW']]
    if (request.action === 'viewDefinition')
      return 'WITH totals AS (SELECT SUM(amount) AS total FROM orders) SELECT * FROM totals'
    if (request.action !== 'lineageMetadata') throw Error('意外请求')
    const view = request.table.name === 'summary'
    return {
      kind: view ? 'view' : 'table',
      columns: [{ name: view ? 'total' : 'amount', ty: 'numeric' }],
      dependencies: view ? [{ schema: 'main', name: 'orders' }] : [],
    }
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, 'summary')
  const editor = area.getByLabel('血缘 SQL')
  await expect(area.getByRole('button', { name: '仅看静态' })).toBeVisible()
  await expect(editor).toContainText('CREATE VIEW `main`.`summary` AS')
  await canvas.getByRole('button', { name: '字段 main.summary.total' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['amount', 'total', 'total'])
  await expect(canvas.getByRole('button', { name: '字段 totals.total' })).toBeVisible()
  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('SELECT * FROM main.summary')
  await editor.press('Meta+Enter')
  await area.getByRole('button', { name: '补充元数据' }).click()
  await expect(canvas.getByRole('button', { name: '字段 查询结果.total' })).toBeVisible()
  await expect(editor).toHaveText('SELECT * FROM main.summary')
})

test('MySQL 视图的嵌套 JOIN 保留取值连线和排名的窗口条件', async ({ page }) => {
  const view = 'v_product_ranking'
  const columns: Record<string, string[]> = {
    products: ['id', 'category_id'],
    categories: ['id', 'name'],
    order_items: ['product_id', 'quantity', 'unit_price'],
    [view]: ['product_id', 'category', 'revenue', 'rank_in_category'],
  }
  const body = `SELECT p.id AS product_id, cat.name AS category,
    COALESCE(SUM((oi.quantity * oi.unit_price)), 0) AS revenue,
    RANK() OVER (PARTITION BY p.category_id ORDER BY SUM(oi.quantity * oi.unit_price) DESC) AS rank_in_category
    FROM ((\`main\`.\`products\` p JOIN \`main\`.\`categories\` cat ON ((cat.id = p.category_id)))
      LEFT JOIN \`main\`.\`order_items\` oi ON ((oi.product_id = p.id))) GROUP BY p.id, cat.name, p.category_id`
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [[view, 'VIEW']]
    if (request.action === 'viewDefinition') return body
    if (request.action !== 'lineageMetadata') throw Error('意外请求')
    const { schema, name } = request.table
    return {
      kind: name === view ? 'view' : 'table',
      columns: columns[name].map((name) => ({ name, ty: 'int' })),
      dependencies:
        name === view ? ['products', 'categories', 'order_items'].map((name) => ({ schema, name })) : [],
    }
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, view)
  await expect(area.getByRole('button', { name: '仅看静态' })).toBeVisible()
  await expect(area.getByLabel('血缘 SQL')).toContainText('CREATE VIEW `main`.`v_product_ranking` AS')
  await expect(canvas.locator('.wire')).toHaveCount(4)
  await canvas.getByRole('button', { name: '字段 main.v_product_ranking.revenue' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['quantity', 'unit_price', 'revenue'])
  await canvas.getByRole('button', { name: '字段 main.v_product_ranking.rank_in_category' }).click()
  await expect(area.getByLabel('血缘详情')).toContainText('WINDOW · main.order_items.unit_price')
  await area.getByRole('button', { name: '影响条件', exact: true }).click()
  await expect(canvas.getByRole('button', { name: '字段 main.order_items.unit_price' })).toHaveClass(
    /linked/,
  )
})

test('MySQL 递归视图 v_category_tree 的路径贯穿分类表、CTE 和视图，深度由递归计算', async ({ page }) => {
  const view = 'v_category_tree'
  const body = `WITH RECURSIVE \`tree\` AS (
    SELECT id, parent_id, name, CAST(name AS CHAR(1000) CHARSET utf8mb4) AS path, 1 AS depth
    FROM main.categories WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, c.parent_id, c.name, CONCAT(tree.path, ' > ', c.name), (tree.depth + 1)
    FROM (main.categories c JOIN tree ON ((c.parent_id = tree.id))))
    SELECT tree.id, tree.parent_id, tree.name, tree.path, tree.depth FROM tree`
  const requests: string[] = []
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [[view, 'VIEW']]
    if (request.action === 'viewDefinition') return body
    if (request.action !== 'lineageMetadata') throw Error('意外请求')
    const { schema, name } = request.table
    requests.push(name)
    const columns = ['id', 'parent_id', 'name']
    if (name === view) columns.push('path', 'depth')
    return {
      kind: name === view ? 'view' : 'table',
      columns: columns.map((name) => ({ name, ty: 'text' })),
      dependencies: name === view ? [{ schema, name: 'categories' }] : [],
    }
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, view)
  const editor = area.getByLabel('血缘 SQL')
  await expect(area.getByRole('button', { name: '仅看静态' })).toBeVisible()
  await expect(editor).toContainText('CREATE VIEW \`main\`.\`v_category_tree\` AS')
  await expect(editor).toContainText('CHARSET utf8mb4')
  expect(requests).toEqual([view, 'categories'])
  await expect(canvas.locator('.wire')).toHaveCount(9)
  await canvas.getByRole('button', { name: '字段 main.v_category_tree.path' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['name', 'path', 'path'])
  await expect(editor.locator('.lineage-mark')).toHaveText('tree.path')
  await canvas.getByRole('button', { name: '字段 main.v_category_tree.depth' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['depth', 'depth'])
  await area.getByRole('button', { name: '影响条件', exact: true }).click()
  await expect(canvas.getByRole('button', { name: '字段 main.categories.parent_id' })).toHaveClass(/linked/)
  await area.getByRole('button', { name: '影响条件', exact: true }).click()

  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('SELECT path FROM main.v_category_tree')
  await editor.press('Meta+Enter')
  await area.getByRole('button', { name: '补充元数据' }).click()
  await expect(area.getByRole('button', { name: '仅看静态' })).toBeVisible()
  await canvas.getByRole('button', { name: '字段 查询结果.path' }).click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['name', 'path', 'path'])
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

for (const [definition, warning] of [
  [null, '视图定义不可见'],
  ['SELECT ( FROM orders', '无法核对视图列'],
  ['SELECT id, amount FROM orders', '无法核对视图列'],
] as const) {
  test(`视图回退仍展开已知列，不猜测上游字段（${definition ?? '无权限'}）`, async ({ page }) => {
    await connectTestSession(page, (request) => {
      if (request.action === 'objects') return [['paid_orders', 'VIEW']]
      if (request.action === 'viewDefinition') return definition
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
    await expect(area).toContainText(warning)
    if (definition === 'SELECT ( FROM orders') await expect(area).toContainText('SQL 解析失败')
    await expect(area.getByLabel('血缘 SQL')).toHaveText('SELECT * FROM `main`.`paid_orders`')
    await expect(canvas.locator('.wire')).toHaveCount(1)
    await canvas.getByRole('button', { name: '字段 查询结果.id' }).click()
    await expect(canvas.getByRole('button', { name: '字段 main.orders.id' })).not.toHaveClass(/linked/)
  })
}

test('视图定义返回前修改 SQL，不覆盖新输入或继续请求上游', async ({ page }) => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const actions: string[] = []
  await connectTestSession(page, async (request) => {
    if (request.action === 'objects') return [['paid_orders', 'VIEW']]
    actions.push(request.action)
    if (request.action === 'lineageMetadata')
      return {
        kind: 'view',
        columns: [{ name: 'id', ty: 'int' }],
        dependencies: [{ schema: 'main', name: 'orders' }],
      }
    if (request.action !== 'viewDefinition') throw Error('意外请求')
    await pending
    return 'SELECT id FROM orders'
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, 'paid_orders')
  await expect.poll(() => actions).toEqual(['lineageMetadata', 'viewDefinition'])
  const editor = area.getByLabel('血缘 SQL')
  await editor.click()
  await editor.press('Meta+a')
  await page.keyboard.insertText('SELECT item FROM products')
  finish()
  await editor.press('Meta+Enter')
  await expect(canvas.getByRole('button', { name: '字段 查询结果.item' })).toBeVisible()
  await expect(editor).toHaveText('SELECT item FROM products')
  expect(actions).toEqual(['lineageMetadata', 'viewDefinition'])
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

test('小窗口下宽表自动折叠，增加画布高度后恢复字段并保留手动折叠', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const columns = Array.from({ length: 30 }, (_, i) => ({ name: 'col_' + i, ty: 'int' }))
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [['products', 'BASE TABLE']]
    if (request.action === 'lineageMetadata') return { kind: 'table', columns, dependencies: [] }
    throw Error('意外请求')
  })
  const { area, canvas } = await analyzeFromTree(page, 'products')
  const compact = canvas.getByRole('button', { name: '折叠字段' })
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
  await area.getByRole('button', { name: '专注看图' }).click()
  await page.setViewportSize({ width: 880, height: 720 })
  await expect(canvas.locator('.wire.database')).toHaveCount(columns.length)
  await compact.click()
  const scene = canvas.locator('.scene')
  const before = (await scene.boundingBox())!
  await page.setViewportSize({ width: 1440, height: 950 })
  await expect.poll(async () => (await scene.boundingBox())!.x).toBeGreaterThan(before.x)
  await expect(compact).toHaveAttribute('aria-pressed', 'true')
})

test('MySQL v_monthly_sales 的反引号命名窗口保留视图终点和真实取值列', async ({ page }) => {
  const view = 'v_monthly_sales'
  const body =
    "SELECT date_format(`orders`.`placed_at`, '%Y-%m') AS `month`, count(0) AS `orders`,\n" +
    'sum(total_amount) AS revenue, round(avg(total_amount), 2) AS avg_order_value,\n' +
    'lag(sum(total_amount)) OVER `w` AS prev_month_revenue,\n' +
    'round((sum(total_amount)-lag(sum(total_amount)) OVER `w`) / nullif(lag(sum(total_amount)) OVER `w`,0)*100,2) AS mom_growth_pct\n' +
    "FROM `orders` WHERE status IN ('paid','shipped','completed') GROUP BY date_format(placed_at,'%Y-%m') WINDOW `w` AS (ORDER BY date_format(placed_at,'%Y-%m'))"
  await connectTestSession(page, (request) => {
    if (request.action === 'objects') return [[view, 'VIEW']]
    if (request.action === 'viewDefinition') return body
    if (request.action !== 'lineageMetadata') throw Error('仅查看目录')
    const target = request.table.name === view
    return {
      kind: target ? 'view' : 'table',
      columns: (target
        ? ['month', 'orders', 'revenue', 'avg_order_value', 'prev_month_revenue', 'mom_growth_pct']
        : ['id', 'customer_id', 'status', 'shipping_city', 'total_amount', 'placed_at']
      ).map((name) => ({ name, ty: 'int' })),
      dependencies: target ? [{ name: 'orders', schema: 'main' }] : [],
    }
  })
  await page.locator('.tree').getByText('视图', { exact: true }).click()
  const { area, canvas } = await analyzeFromTree(page, view)
  await expect(area.getByRole('button', { name: '仅看静态' })).toBeVisible()
  await expect(area.getByLabel('血缘 SQL')).toContainText('CREATE VIEW `main`.`v_monthly_sales` AS')
  await expect(canvas.getByRole('button', { name: '查询结果', exact: true })).toHaveCount(0)
  await expect(canvas.locator('.wire')).toHaveCount(5)
  const field = (name: string) =>
    canvas.getByRole('button', { name: '字段 main.' + view + '.' + name, exact: true })
  const win = area.getByLabel('血缘详情').getByText(/WINDOW · orders\.placed_at/)
  await expect(win).toHaveCount(1)
  await expect(field('orders')).toContainText('行数')
  await field('mom_growth_pct').click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['total_amount', 'mom_growth_pct'])
  await expect(area.getByLabel('血缘 SQL').locator('.lineage-mark')).toContainText('OVER `w`')
  await expect(win).toHaveCount(1)
  await field('revenue').click()
  await expect(win).toHaveCount(0)
  await field('orders').click()
  await expect(area.getByLabel('血缘详情')).toContainText('统计当前查询处理后的行数')
})
