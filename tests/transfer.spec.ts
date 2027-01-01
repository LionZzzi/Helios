import { expect, test, type Page } from '@playwright/test'
import type { Request } from '../src/types'
import type { Job } from '../src/transfer/model'
import { availableName } from '../src/transfer/model'

async function setup(page: Page) {
  const jobs: Job[] = []
  await page.exposeFunction('saveJob', (job: Job) => jobs.push(job))
  await page.exposeFunction('transferRequest', (req: Request, db: string) => {
    if (req.action === 'objects') {
      if (req.group !== 'tables') return []
      return (
        db === 'main'
          ? [
              'customers',
              'orders',
              'order_items',
              'products',
              'stores',
              'warehouses',
              'accounts',
              'order_log',
              'coupons',
              'invoices',
              'vendors',
            ]
          : ['orders', 'archive']
      ).map((name) => [name, 'BASE TABLE'])
    }
    if (req.action === 'schemas') return [['public'], ['analytics']]
    if (req.action === 'page')
      return {
        columns: [{ name: 'id' }, { name: 'title' }],
        rows: [
          ['42', '测试订单'],
          ['43', null],
        ],
      }
    return []
  })
  await page.addInitScript(() => {
    const w = window as any
    const profile = {
      id: 'mysql',
      name: '开发库',
      kind: 'mysql',
      host: 'db.test',
      port: 3306,
      user: 'tester',
      database: 'main',
      remember: true,
      tls: true,
      color: '',
    }
    const prefs: Record<string, unknown>[] = [profile]
    prefs.push(
      { ...prefs[0], id: 'postgres', kind: 'postgres', name: '生产环境', production: true },
      { ...prefs[0], id: 'readonly', name: '只读连接', readOnly: true },
    )
    localStorage.setItem('helios.profiles', JSON.stringify(prefs))
    w.isTauri = true
    w.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: 'main' } }, transformCallback: () => 1 }
    let finish: () => void
    w.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command.startsWith('plugin:') || command === 'ping') return
      if (command === 'connect') return { version: '8.4', database: 'main' }
      if (command === 'run')
        return args.request.action === 'databases'
          ? [['main'], ['qa']]
          : w.transferRequest(args.request, args.database)
      if (command === 'preview_transfer') {
        if (w.previewError) throw Error('目标表已存在')
        const t = args.table
        const names = ['id', 'title', 'total_amount', 'created_at', 'customer_id', 'status']
        const types = ['int', 'varchar(80)', 'decimal(12,2)', 'datetime', 'int', 'varchar(24)']
        const columns = names.map((name, i) => ({ name, ty: types[i] }))
        return {
          fields: columns.map(({ name, ty }, i) => ({
            name,
            ty,
            pk: i === 0,
            targetType: ty,
            target: t.columns ? t.columns[i].target : name,
          })),
          targets: t.mode === 'append' ? columns : [],
          warnings: t.mode === 'append' ? [] : ['使用原生 LIKE 建表，不复制外键、触发器和权限。'],
          errors: t.columns?.[0].target === null ? ['新建表需要保留完整主键'] : [],
          ddl: t.mode === 'append' ? '' : 'CREATE TABLE ' + t.target + ' LIKE ' + t.source,
          readSql: 'SELECT * FROM ' + t.source,
          writeSql: 'INSERT INTO ' + t.target + ' VALUES (?, ?)',
          stamp: 'checked',
        }
      }
      if (command === 'run_transfer') {
        await w.saveJob(args.job)
        if (w.waitForStop) {
          args.progress.onmessage({ index: 0, stage: 'writing', committed: 100, read: 100 })
          await new Promise<void>((resolve) => {
            finish = resolve
          })
          return [
            { index: 0, stage: 'cancelled', committed: 100, read: 100, created: true, error: '已停止传输' },
          ]
        }
        return args.job.tables.map((table: any, index: number) => ({
          index,
          stage: 'done',
          error: '',
          committed: table.mode === 'structure' ? 0 : 11,
          read: table.mode === 'structure' ? 0 : 11,
        }))
      }
      if (command === 'cancel_transfer') {
        finish()
        return
      }
      throw Error(command)
    }
  })
  await page.goto('/')
  await page.locator('.tree-row.root').first().click()
  await page.locator('.root .online').first().waitFor()
  await page.getByRole('banner').getByRole('button', { name: '数据传输' }).click()
  return jobs
}
const dialog = (p: Page) => p.getByRole('dialog', { name: '数据传输', exact: true })
async function shot(p: Page, name: string) {
  if (process.env.HELIOS_TRANSFER_SHOTS) await p.screenshot({ path: '.local/transfer-' + name + '.png' })
}
test('首页入口及没有配置时新建连接', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '数据传输' }).click()
  await expect(dialog(page)).toContainText('还没有数据库连接')
  await dialog(page).getByRole('button', { name: '新建连接' }).click()
  await expect(page.getByRole('dialog', { name: '新建连接' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
})
test('同库重名建议、切换数据库、多表配置、预览和确认', async ({ page }) => {
  const jobs = await setup(page)
  const d = dialog(page)
  await d.getByLabel('选择源表 orders', { exact: true }).check()
  const target = d.getByLabel('orders 目标表')
  await expect(target).toHaveValue('orders_copy')
  await target.fill('orders')
  await expect(d.getByRole('button', { name: '下一步' })).toBeDisabled()
  await d.getByLabel('目标数据库', { exact: true }).selectOption('qa')
  await expect(target).toHaveValue('orders_copy')
  await d.getByLabel('选择源表 customers').check()
  await d.getByLabel('选择源表 products').check()
  await d.getByLabel('orders 传输方式').selectOption('append')
  await d.getByLabel('customers 传输方式').selectOption('structure')
  await expect(d.getByLabel('orders 目标表')).toHaveValue('orders')
  await shot(page, 'selection')
  await d.getByText('下一步').click()
  await expect(d.getByLabel('title 目标字段')).toHaveValue('title')
  await d.getByText('源数据预览').click()
  await expect(d.getByText('测试订单')).toBeVisible()
  await d.getByText('SQL 预览').click()
  await expect(d.locator('pre')).toContainText('INSERT INTO orders')
  await d.getByRole('button', { name: /customers/ }).click()
  await d.getByLabel('传输字段 id', { exact: true }).uncheck()
  await expect(d.getByText('新建表需要保留完整主键')).toBeVisible()
  await expect(d.getByText('开始传输')).toBeDisabled()
  await d.getByLabel('传输字段 id', { exact: true }).check()
  await expect(d.getByText('开始传输')).toBeEnabled()
  await d.getByLabel('title 目标字段').fill('display_name')
  await expect(d.getByText('开始传输')).toBeEnabled()
  await shot(page, 'mapping')
  await d.getByLabel('每批行数').selectOption('100')
  await d.getByText('开始传输').click()
  await expect(page.getByRole('dialog', { name: '确认数据传输？' })).toContainText('qa')
  await page.keyboard.press('Escape')
  expect(jobs).toHaveLength(0)
  await d.getByText('开始传输').click()
  await page.getByRole('button', { name: '确认传输' }).click()
  await expect(d.getByText('传输完成', { exact: true })).toBeVisible()
  await expect(d).toContainText('已提交 22 行')
  expect(jobs).toHaveLength(1)
  expect(jobs[0].route.to.database).toBe('qa')
  expect(jobs[0].batchSize).toBe(100)
  expect(jobs[0].tables.map((t) => t.mode)).toEqual(['append', 'structure', 'copy'])
  expect(jobs[0].tables[1].columns?.[1].target).toBe('display_name')
  await shot(page, 'result')
  await d.getByText('再次传输').click()
  await expect(d.getByLabel('选择源表 orders', { exact: true })).not.toBeChecked()
})
test('跨连接选择模式、拒绝只读、生产确认、进度与停止', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const jobs = await setup(page)
  const d = dialog(page)
  await d.getByLabel('目标连接', { exact: true }).selectOption('readonly')
  await expect(d.getByRole('alert')).toContainText('只读')
  await d.getByLabel('目标连接', { exact: true }).selectOption('postgres')
  await d.getByRole('button', { name: '连接目标数据库' }).click()
  await d.getByLabel('目标模式').selectOption('analytics')
  await d.getByLabel('搜索源表').fill('orders')
  await d.getByText('全选匹配项').click()
  await page.evaluate(() => {
    document.documentElement.classList.add('dark')
    ;(window as any).waitForStop = true
  })
  const source = await d.locator('.source-list').boundingBox()
  const input = await d.getByLabel('搜索源表').boundingBox()
  expect(input!.x + input!.width).toBeLessThan(source!.x + source!.width)
  await shot(page, 'small')
  await d.getByText('下一步').click()
  await expect(d.getByText('开始传输')).toBeEnabled()
  await shot(page, 'dark')
  await d.getByText('开始传输').click()
  await expect(page.getByRole('dialog', { name: '确认向生产环境传输？' })).toContainText('analytics')
  await page.getByText('确认生产写入').click()
  await expect(d).toContainText('已提交 100 行')
  await page.keyboard.press('Escape')
  await d.getByText('后台运行').click()
  await expect(d).toHaveCount(0)
  await page.getByRole('banner').getByText('数据传输中').click()
  await expect(d).toContainText('已提交 100 行')
  await d.getByText('停止传输').click()
  await expect(d.getByText('传输已停止')).toBeVisible()
  await expect(d).toContainText('已提交 100 行')
  expect(jobs[0].route.to).toEqual({ id: 'postgres', database: 'main', schema: 'analytics' })
  expect(jobs[0].production).toBeTruthy()
})
test('切换传输方向时丢弃旧映射，预检失败不允许写入', async ({ page }) => {
  const jobs = await setup(page)
  const d = dialog(page)
  await d.getByLabel('目标数据库', { exact: true }).selectOption('qa')
  await d.getByLabel('选择源表 customers').check()
  await d.getByTitle('交换源和目标').click()
  await expect(d.getByLabel('源数据库', { exact: true })).toHaveValue('qa')
  await expect(d.getByText('下一步')).toBeDisabled()
  await d.getByLabel('选择源表 archive').check()
  await page.evaluate(() => {
    ;(window as any).previewError = true
  })
  await d.getByText('下一步').click()
  await expect(d.getByRole('alert')).toContainText('目标表已存在')
  await expect(d.getByText('开始传输')).toBeDisabled()
  expect(jobs).toHaveLength(0)
})
test('新表名遵守两端长度限制并避开已用名称', () => {
  expect(availableName('ORDERS', 'mysql', new Set(['orders', 'orders_copy']))).toBe('ORDERS_copy2')
  const long = '应用'.repeat(20)
  const next = availableName(long, 'postgres', new Set([long]))
  expect(new TextEncoder().encode(next).length).toBeLessThanOrEqual(63)
  expect(next).toMatch(/_copy$/)
})
