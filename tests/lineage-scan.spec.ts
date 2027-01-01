import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

async function scan(page: Page) {
  await page.locator('.tree').getByText('main', { exact: true }).click({ button: 'right' })
  await page.locator('.db-menu').getByRole('button', { name: '全库血缘扫描' }).click({ timeout: 3000 })
  return page.getByRole('region', { name: '数据库血缘图谱' })
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const cols = (...names: string[]) => names.map((name) => ({ name, ty: 'numeric' }))

test('右键数据库扫描未展开的视图，共享上游，直接查看字段路径，重启后无旧图', async ({ page }) => {
  const requests: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'objects')
      return r.group === 'views'
        ? [
            ['monthly', 'VIEW'],
            ['report', 'VIEW'],
          ]
        : []
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition')
      return r.table.name === 'monthly'
        ? 'SELECT SUM(total_amount) AS revenue FROM orders'
        : 'SELECT revenue AS gross FROM monthly'
    if (r.action === 'lineageMetadata') {
      const { name, schema } = r.table
      requests.push(schema + '.' + name)
      if (name === 'orders') return { kind: 'table', columns: cols('total_amount'), dependencies: [] }
      return {
        kind: 'view',
        columns: cols(name === 'monthly' ? 'revenue' : 'gross'),
        dependencies: [{ schema, name: name === 'monthly' ? 'orders' : 'monthly' }],
      }
    }
    requests.push('意外请求 ' + r.action)
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  await expect(workspace).toContainText('2 个视图')
  expect(requests.sort()).toEqual(['main.monthly', 'main.orders', 'main.report'])
  const canvas = page.getByLabel('血缘画布')
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await expect(canvas).not.toContainText('查询结果')
  await expect(button(page, 'main.monthly')).not.toContainText('main.')
  await expect(button(page, 'main.monthly')).toContainText('monthly')
  await button(page, '字段血缘').click()
  await button(page, '字段 main.report.gross').click()
  await expect(canvas.locator('.field-row.linked code')).toHaveText(['total_amount', 'revenue', 'gross'])
  await page.reload()
  await button(page, '血缘分析').click()
  await expect(button(page, '扫描')).toBeDisabled()
  await expect(page.getByLabel('SQL 来源').locator('option')).toHaveCount(1)
  await expect(page.getByLabel('对象 SQL 定义')).toHaveCount(0)
  await expect(button(page, '图谱定位 main.monthly')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})

test('MySQL 全库扫描能核对 v_customer_ranking 的库名加别名引用，排名只受窗口字段影响', async ({ page }) => {
  const shared = ['customer_id', 'name', 'city', 'tier', 'order_count', 'lifetime_spend']
  const stats = 'v_customer_stats'
  const ranking = 'v_customer_ranking'
  const body = [
    'SELECT `main`.`cs`.`customer_id` AS `customer_id`, `main`.`cs`.`name` AS `name`,',
    '`main`.`cs`.`city` AS `city`, `main`.`cs`.`tier` AS `tier`,',
    '`main`.`cs`.`order_count` AS `order_count`, `main`.`cs`.`lifetime_spend` AS `lifetime_spend`,',
    'row_number() OVER (ORDER BY `main`.`cs`.`lifetime_spend` DESC) AS `overall_rank`,',
    'row_number() OVER (PARTITION BY `main`.`cs`.`city` ORDER BY `main`.`cs`.`lifetime_spend` DESC) AS `rank_in_city`',
    'FROM `main`.`v_customer_stats` `cs`',
  ].join(' ')
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return r.group === 'views' ? [[ranking, 'VIEW']] : []
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition' && r.table.name === ranking) return body
    if (r.action === 'lineageMetadata' && r.table.schema === 'main') {
      if (r.table.name === ranking)
        return {
          kind: 'view',
          columns: cols(...shared, 'overall_rank', 'rank_in_city'),
          dependencies: [{ schema: 'main', name: stats }],
        }
      if (r.table.name === stats)
        return {
          kind: 'view',
          columns: cols(...shared, 'avg_order_value', 'last_order_at', 'days_since_last_order'),
          dependencies: [],
        }
    }
    throw Error('意外请求 ' + r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  await expect(workspace).not.toContainText('无法核对视图列')
  await expect(workspace).toContainText('已核对 1 个视图的字段映射')
  await button(page, '字段血缘').click()
  const canvas = page.getByLabel('血缘画布')
  await expect(canvas.locator('.wire')).toHaveCount(6)
  await button(page, '影响条件').click()
  await expect(canvas.locator('.wire.conditional')).toHaveCount(3)
  const spend = button(page, '字段 main.v_customer_stats.lifetime_spend')
  const city = button(page, '字段 main.v_customer_stats.city')
  await button(page, '字段 main.v_customer_ranking.overall_rank').click()
  await expect(spend).toHaveClass(/linked/)
  await expect(city).not.toHaveClass(/linked/)
  await button(page, '字段 main.v_customer_ranking.rank_in_city').click()
  await expect(spend).toHaveClass(/linked/)
  await expect(city).toHaveClass(/linked/)
})

test('库名与别名所属库不一致时显示具体的未核对字段，保留表级依赖', async ({ page }) => {
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return r.group === 'views' ? [['v_rank', 'VIEW']] : []
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition') return 'SELECT other.cs.id FROM main.customers cs'
    if (r.action === 'lineageMetadata')
      return r.table.name === 'customers'
        ? { kind: 'table', columns: cols('id'), dependencies: [] }
        : { kind: 'view', columns: cols('id'), dependencies: [{ schema: 'main', name: 'customers' }] }
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  await expect(workspace).toContainText('无法唯一确定字段 other.cs.id 的来源')
  await expect(workspace).toContainText('仅表级')
  const canvas = page.getByLabel('血缘画布')
  await expect(canvas.locator('.wire')).toHaveCount(1)
  await button(page, '字段血缘').click()
  await expect(canvas.locator('.wire')).toHaveCount(0)
})

test('右键模式只扫描该模式的对象，保留跨模式来源，刷新后仍可切回全库', async ({ page }) => {
  const catalogs = new Set<string>()
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return [['sales'], ['reports']]
      if (r.action === 'objects' || r.action === 'browse') {
        catalogs.add(r.schema)
        return r.group === 'views' ? [['daily', 'VIEW']] : []
      }
      if (r.action === 'viewDefinition') return 'SELECT amount FROM sales.orders'
      if (r.action === 'lineageMetadata')
        return r.table.name === 'orders'
          ? { kind: 'table', columns: cols('amount'), dependencies: [] }
          : { kind: 'view', columns: cols('amount'), dependencies: [{ schema: 'sales', name: 'orders' }] }
      throw Error(r.action)
    },
    'postgres',
  )
  await page.locator('.tree').getByText('reports', { exact: true }).click({ button: 'right' })
  await button(page, '模式血缘扫描').click({ timeout: 3000 })
  await expect(button(page, '血缘分析')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('region', { name: '数据库血缘图谱' })).toBeVisible()
  await button(page, '扫描').click()
  const scope = page.getByRole('combobox', { name: '扫描模式' })
  await expect(scope).toHaveValue('reports')
  await expect(button(page, 'reports.daily')).toBeVisible()
  await expect(button(page, 'sales.orders')).toBeVisible()
  await expect(button(page, 'sales.daily')).toHaveCount(0)
  await button(page, '刷新图谱').click()
  await expect(button(page, '刷新图谱')).toBeVisible()
  expect([...catalogs]).toEqual(['reports'])
  await button(page, '扫描').click()
  await scope.selectOption('')
  await expect(page.getByLabel('血缘画布')).toHaveCount(0)
  await button(page, '全库血缘扫描').click()
  await expect(button(page, 'sales.daily')).toBeVisible()
  await expect(button(page, 'reports.daily')).toBeVisible()
  await button(page, '扫描').click()
  await scope.selectOption('sales')
  await button(page, '模式血缘扫描').click()
  await expect(button(page, 'sales.daily')).toBeVisible()
  await expect(button(page, 'reports.daily')).toHaveCount(0)
  await button(page, '数据库连接').click()
  await scan(page)
  await button(page, '扫描').click()
  await expect(scope).toHaveValue('')
  await expect(button(page, 'reports.daily')).toBeVisible()
})

test('模式失效时保留原目标并提示，不会自动扫描其他模式', async ({ page }) => {
  let dropped = false
  const catalogs: string[] = []
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return dropped ? [['public']] : [['public'], ['reports']]
      if (r.action === 'objects' || r.action === 'browse') {
        catalogs.push(r.schema)
        return []
      }
      throw Error(r.action)
    },
    'postgres',
  )
  await page.locator('.tree').getByText('reports', { exact: true }).click({ button: 'right' })
  dropped = true
  await button(page, '模式血缘扫描').click()
  await expect(page.getByText('所选模式已不可用，请重新选择。')).toBeVisible()
  await button(page, '扫描').click()
  await expect(page.getByRole('combobox', { name: '扫描模式' })).toHaveValue('reports')
  expect(catalogs).toEqual([])
})

test('模式列表读取失败可单独重试，恢复后可选择模式，重新打开菜单无需重读目录', async ({ page }) => {
  let fail = false
  let reads = 0
  await connectTestSession(
    page,
    (r) => {
      if (r.action !== 'schemas') throw Error(r.action)
      reads++
      if (fail) throw Error('目录暂时不可用')
      return [['public'], ['reports']]
    },
    'postgres',
  )
  await page.locator('.tree').getByText('reports', { exact: true }).waitFor()
  fail = true
  await button(page, '血缘分析').click()
  const menu = button(page, '扫描')
  await menu.click()
  await expect(page.getByRole('alert')).toContainText('无法读取模式列表')
  fail = false
  await button(page, '重新加载模式').click()
  const scope = page.getByRole('combobox', { name: '扫描模式' })
  await scope.selectOption('reports')
  const before = reads
  await page.keyboard.press('Escape')
  await menu.click()
  await expect(scope).toHaveValue('reports')
  expect(reads).toBe(before)
})

test('PostgreSQL 扫描所有可见模式，跨模式同名表互不混淆，无定义时保留物化视图的目录依赖', async ({
  page,
}) => {
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return [['public'], ['sales'], ['reporting']]
      if (r.action === 'objects') {
        if (r.schema === 'reporting' && r.group === 'materialized')
          return [['snapshot', 'MATERIALIZED VIEW']]
        return r.schema !== 'reporting' && r.group === 'views' ? [['daily', 'VIEW']] : []
      }
      if (r.action === 'browse') return []
      if (r.action === 'viewDefinition') return 'SELECT amount AS total FROM orders'
      if (r.action === 'ddl' && r.table.name === 'snapshot') throw Error('没有读取该对象的权限')
      if (r.action === 'lineageMetadata') {
        const { name, schema } = r.table
        if (name === 'orders') return { kind: 'table', columns: cols('amount'), dependencies: [] }
        return {
          kind: 'view',
          columns: cols('total'),
          dependencies: [
            name === 'snapshot' ? { schema: 'sales', name: 'daily' } : { schema, name: 'orders' },
          ],
        }
      }
      throw Error(r.action)
    },
    'postgres',
  )
  const workspace = await scan(page)
  await expect(workspace).toContainText('3 个视图')
  await expect(workspace).toContainText('reporting.snapshot')
  await expect(workspace).toContainText('仅表级')
  const canvas = page.getByLabel('血缘画布')
  await expect(canvas.locator('.wire')).toHaveCount(3)
  await expect(button(page, 'sales.daily')).toContainText('sales.')
  await button(page, 'reporting.snapshot').click()
  await button(page, '影响分析').click()
  await page.getByLabel('影响方向').selectOption('up')
  await expect(page.getByLabel('影响清单')).toContainText('sales.orders')
  await expect(page.getByLabel('影响清单')).not.toContainText('public.orders')
  await button(page, '字段血缘').click()
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await button(page, '字段 sales.daily.total').click()
  await expect(button(page, '字段 sales.orders.amount')).toHaveClass(/linked/)
  await expect(button(page, '字段 public.orders.amount')).not.toHaveClass(/linked/)
})

test('单个对象权限不足、其他库的上游或无法解析的视图都不妨碍其余视图', async ({ page }) => {
  const reads: string[] = []
  const defs: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'objects')
      return r.group === 'views'
        ? ['denied', 'broken', 'hidden', 'linked', 'good'].map((v) => [v, 'VIEW'])
        : []
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition') {
      defs.push(r.table.name)
      if (r.table.name === 'hidden') throw Error('permission denied')
      if (r.table.name === 'broken') return 'select ('
      return 'SELECT amount FROM orders'
    }
    if (r.action === 'lineageMetadata') {
      const { schema, name } = r.table
      reads.push(schema + '.' + name)
      if (name === 'denied') throw Error('权限不足')
      if (name === 'orders') return { kind: 'table', columns: cols('amount'), dependencies: [] }
      return {
        kind: 'view',
        columns: cols('amount'),
        dependencies: [{ schema: name === 'linked' ? 'private' : schema, name: 'orders' }],
      }
    }
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  for (const name of ['denied', 'broken', 'hidden', 'linked'])
    await expect(workspace).toContainText('main.' + name)
  expect(reads).not.toContain('private.orders')
  expect(defs).not.toContain('denied')
  await expect(page.getByLabel('血缘画布').locator('.wire')).toHaveCount(4)
  await button(page, '字段血缘').click()
  await expect(page.getByLabel('血缘画布').locator('.wire')).toHaveCount(1)
  await button(page, '字段 main.good.amount').click()
  await expect(button(page, '字段 main.orders.amount')).toHaveClass(/linked/)
  await expect(button(page, '字段 main.linked.amount')).not.toHaveClass(/linked/)
})

test('MySQL 存储过程以独立节点展示读写，忽略注释和字符串中的 SQL，标记动态 SQL', async ({ page }) => {
  const calls: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'browse' && r.group === 'procedures') return [['refresh_sales', null, '']]
    if (r.action === 'objectSource' && r.group === 'procedures')
      return (
        'CREATE DEFINER=`admin`@`%` PROCEDURE `refresh_sales`() SQL SECURITY INVOKER BEGIN\n' +
        "/* SELECT * FROM commented; */ SET @q = 'SELECT * FROM fake;';\n" +
        "INSERT INTO daily_sales (gross) SELECT SUM(total_amount) FROM orders WHERE status='paid';\n" +
        'PREPARE stmt FROM @q; EXECUTE stmt; DEALLOCATE PREPARE stmt; END'
      )
    if (r.action === 'lineageMetadata') {
      calls.push(r.table.schema + '.' + r.table.name)
      return {
        kind: 'table',
        dependencies: [],
        columns: r.table.name === 'orders' ? cols('total_amount', 'status') : cols('gross', 'id'),
      }
    }
    calls.push('意外请求 ' + r.action)
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('1 个存储过程')
  await expect(workspace).toContainText('动态 SQL')
  expect(calls.sort()).toEqual(['main.daily_sales', 'main.orders'])
  const canvas = page.getByLabel('血缘画布')
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await expect(button(page, 'main.refresh_sales')).toContainText('存储过程')
  await button(page, 'main.daily_sales').click()
  await button(page, '影响分析').click()
  await page.getByLabel('影响方向').selectOption('up')
  await expect(page.getByLabel('影响清单')).toContainText('main.orders')
  await expect(page.getByLabel('影响清单')).toContainText('main.refresh_sales')
  await expect(page.getByLabel('影响清单')).not.toContainText('admin')
  await button(page, '字段血缘').click()
  await button(page, '字段 main.daily_sales.gross').click()
  await expect(button(page, '字段 main.orders.total_amount')).toHaveClass(/linked/)
  await expect(button(page, '字段 main.orders.status')).not.toHaveClass(/linked/)
  await button(page, '影响条件').click()
  await expect(button(page, '字段 main.orders.status')).toHaveClass(/linked/)
})

test('PostgreSQL 按签名读取重载过程，识别带标签的过程体，跳过动态语句和模式不确定的表', async ({
  page,
}) => {
  const calls: string[] = []
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return [['sales'], ['reporting']]
      if (r.action === 'objects') return []
      if (r.action === 'browse')
        return r.schema === 'sales'
          ? []
          : [
              ['refresh', 'IN x integer', '', '123'],
              ['refresh', 'IN x text', '', '456'],
            ]
      if (r.action === 'objectSource') {
        calls.push('proc:' + r.identity)
        return r.identity === '123'
          ? 'CREATE OR REPLACE PROCEDURE reporting.refresh(IN x integer) LANGUAGE plpgsql AS $func$\n' +
              "BEGIN INSERT INTO reporting.daily SELECT amount FROM sales.orders; EXECUTE 'SELECT a FROM sales.fake;'; END;\n$func$"
          : 'CREATE OR REPLACE PROCEDURE reporting.refresh(IN x text) LANGUAGE sql AS $$\n' +
              'SELECT amount FROM sales.returns; SELECT amount FROM orders;\n$$'
      }
      if (r.action === 'lineageMetadata') {
        calls.push(r.table.schema + '.' + r.table.name)
        return {
          kind: 'table',
          dependencies: [],
          columns: cols(r.table.name === 'daily' ? 'gross' : 'amount'),
        }
      }
      throw Error(r.action)
    },
    'postgres',
  )
  const workspace = await scan(page)
  await expect(workspace).toContainText('2 个存储过程')
  await expect(workspace).toContainText('动态 SQL')
  await expect(workspace).toContainText('未限定模式')
  expect(calls.sort()).toEqual(['proc:123', 'proc:456', 'reporting.daily', 'sales.orders', 'sales.returns'])
  await expect(button(page, 'reporting.refresh(IN x integer)')).toBeVisible()
  await expect(button(page, 'reporting.refresh(IN x text)')).toBeVisible()
  await button(page, '字段血缘').click()
  await button(page, '字段 reporting.daily.gross').click()
  await expect(button(page, '字段 sales.orders.amount')).toHaveClass(/linked/)
  await expect(button(page, '字段 sales.returns.amount')).not.toHaveClass(/linked/)
})

test('物化视图从可读的物化定义核对字段，普通视图定义不可见时保留目录限制', async ({ page }) => {
  const requested: string[] = []
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'schemas') return [['sales']]
      if (r.action === 'objects')
        return r.group === 'materialized'
          ? [['daily AS totals', 'MATERIALIZED VIEW']]
          : r.group === 'views'
            ? [['secret', 'VIEW']]
            : []
      if (r.action === 'browse') return []
      if (r.action === 'lineageMetadata')
        return r.table.name === 'orders'
          ? { kind: 'table', dependencies: [], columns: cols('amount') }
          : { kind: 'view', columns: cols('gross'), dependencies: [{ schema: 'sales', name: 'orders' }] }
      if (r.action === 'viewDefinition') return null
      if (r.action === 'ddl') {
        requested.push(r.table.name)
        return 'CREATE MATERIALIZED VIEW "sales"."daily AS totals" AS\nSELECT SUM(amount) AS gross FROM sales.orders;'
      }
      throw Error(r.action)
    },
    'postgres',
  )
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  expect(requested).toEqual(['daily AS totals'])
  await expect(workspace).toContainText('sales.secret')
  await expect(button(page, 'sales.daily AS totals')).toContainText('物化视图')
  await button(page, '字段血缘').click()
  await button(page, '字段 sales.daily AS totals.gross').click()
  await expect(button(page, '字段 sales.orders.amount')).toHaveClass(/linked/)
  await expect(page.getByLabel('血缘画布').locator('.wire')).toHaveCount(1)
})

test('翻过目录首屏的 200 个视图，共享基表只读取一次，扫描摘要统计关联表', async ({ page }) => {
  const offsets: number[] = []
  const reads: string[] = []
  const views = Array.from({ length: 201 }, (_, i) => ['v_' + (i + 1), 'VIEW'])
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') {
      if (r.group !== 'views') return []
      offsets.push(r.offset)
      return views.slice(r.offset, r.offset + 201)
    }
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition') return 'SELECT id FROM customers'
    if (r.action === 'lineageMetadata') {
      const { schema, name } = r.table
      reads.push(name)
      return name === 'customers'
        ? { kind: 'table', columns: cols('id'), dependencies: [] }
        : { kind: 'view', columns: cols('id'), dependencies: [{ schema, name: 'customers' }] }
    }
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成', { timeout: 12000 })
  expect(offsets).toEqual([0, 200])
  expect(reads).toHaveLength(202)
  await expect(workspace).toContainText('201 个视图')
  await expect(workspace).toContainText('1 张关联表')
  await button(page, '搜索血缘').click()
  await page.getByLabel('搜索图谱对象和字段').fill('v_201')
  await button(page, '图谱定位 main.v_201').click()
  await expect(button(page, 'main.customers')).toBeVisible()
})

test('取消时丢弃迟到的目录响应，不写入来源，空库可以重新扫描', async ({ page }) => {
  const reads: string[] = []
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  let empty = false
  await connectTestSession(page, async (r) => {
    if (r.action === 'objects') return r.group === 'views' && !empty ? [['monthly', 'VIEW']] : []
    if (r.action === 'browse') return []
    reads.push(r.action)
    if (r.action === 'lineageMetadata') {
      await pending
      return { kind: 'view', columns: cols('amount'), dependencies: [{ schema: 'main', name: 'orders' }] }
    }
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect.poll(() => reads).toEqual(['lineageMetadata'])
  await button(page, '取消扫描').click()
  await button(page, '扫描').click()
  await expect(button(page, '全库血缘扫描')).toBeVisible()
  empty = true
  finish()
  await button(page, '全库血缘扫描').click()
  await expect(workspace).toContainText('未发现可展示')
  await expect(page.getByLabel('血缘画布')).toHaveCount(0)
  await button(page, '刷新图谱').click()
  await expect(workspace).toContainText('未发现可展示')
  expect(reads).toEqual(['lineageMetadata'])
  expect(await page.pageErrors()).toEqual([])
})

test('存储过程的条件分支保留可能的写入，分支中的动态语句不从文本猜测对象', async ({ page }) => {
  const reads: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'browse') return [['archive_sales', null, '']]
    if (r.action === 'objectSource')
      return `CREATE PROCEDURE archive_sales(IN batch_id INT)
        BEGIN
          IF batch_id > 0 THEN
            INSERT INTO archive_orders(amount) SELECT amount FROM orders;
          ELSE
            INSERT INTO backlog(amount) SELECT amount FROM pending_orders;
          END IF;
          IF batch_id = 0 THEN PREPARE q FROM 'SELECT * FROM fake'; END IF;
        END`
    if (r.action === 'lineageMetadata') {
      reads.push(r.table.name)
      return { kind: 'table', columns: cols('amount'), dependencies: [] }
    }
    throw Error(r.action)
  })
  const workspace = await scan(page)
  await expect(workspace).toContainText('扫描完成')
  expect(reads.sort()).toEqual(['archive_orders', 'backlog', 'orders', 'pending_orders'])
  await expect(workspace).toContainText('动态 SQL')
  await expect(workspace).toContainText('控制流')
  await button(page, '字段血缘').click()
  await button(page, '字段 main.backlog.amount').click()
  await expect(button(page, '字段 main.pending_orders.amount')).toHaveClass(/linked/)
  await expect(button(page, '字段 main.orders.amount')).not.toHaveClass(/linked/)
})
