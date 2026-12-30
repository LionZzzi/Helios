import { test, expect, type Page } from '@playwright/test'
import type { Request } from '../src/types'

async function workspace(
  page: Page,
  kind: 'postgres' | 'mysql',
  answer: (r: Request, db: string) => unknown,
  readOnly = false,
) {
  await page.exposeFunction('answer', answer)
  await page.addInitScript(
    ({ kind, readOnly }) => {
      const profile = {
        id: 'fixture',
        kind,
        name: '开发',
        host: 'db.test',
        port: kind === 'mysql' ? 3306 : 5432,
        user: 'tester',
        database: 'shop',
        remember: true,
        tls: true,
        color: '',
        readOnly,
      }
      localStorage.setItem('helios.profiles', JSON.stringify([profile]))
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: () => 1,
          invoke: async (cmd: string, a: any) => {
            if (cmd === 'connect') return { database: 'shop', version: kind === 'mysql' ? '8.4' : '18' }
            if (cmd === 'save_text' || cmd === 'export_table') return (window as any).captureExport(a)
            if (cmd !== 'run') return
            if (a.request.action === 'databases') return [['shop'], ['other']]
            if (a.request.action === 'schemas') return [['public'], ['archive']]
            if (a.request.action === 'catalog') return []
            return (window as any).answer(a.request, a.database)
          },
        },
      })
    },
    { kind, readOnly },
  )
  await page.goto('/')
  const tree = page.locator('.tree')
  await tree.locator('.root').click()
  if (kind === 'postgres') await tree.getByText('public', { exact: true }).click()
  return (name: string) => tree.getByText(name, { exact: true })
}

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

test('空模式首次展开就能看见对象分组', async ({ page }) => {
  const row = await workspace(page, 'postgres', () => [])
  await expect(row('表')).toBeVisible()
  await expect(row('视图')).toBeVisible()
})
test('MySQL 系统视图只出现在视图下，菜单不生成写入语句', async ({ page }) => {
  const row = await workspace(page, 'mysql', (r) =>
    r.action === 'objects' ? [['TABLES', 'SYSTEM VIEW']] : [],
  )
  await row('视图').waitFor()
  await expect(row('TABLES')).toBeHidden()
  await row('视图').click()
  await row('TABLES').click({ button: 'right' })
  await expect(page.locator('.db-menu')).toContainText('生成 SELECT')
  await expect(page.locator('.db-menu')).not.toContainText('生成 DELETE')
  await expect(page.locator('.db-menu')).not.toContainText('编辑视图')
  await row('TABLES').locator('..').locator('.chev').click()
  await row('字段').click({ button: 'right' })
  await page.locator('.db-menu').getByText('预览结构').click()
  await expect(page.locator('dialog')).not.toContainText('编辑结构')
})

test('PG 模式、表分组独立加载，重载函数能打开指定定义，刷新保留路径', async ({ page }) => {
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'objects')
      return [
        ['orders', 'BASE TABLE'],
        ['snapshot', 'MATERIALIZED VIEW'],
      ]
    if (r.action === 'columns') return [{ name: 'id', ty: 'integer', pk: true }]
    if (r.action === 'browse') {
      if (r.group === 'functions')
        return [
          ['fee', 'n bigint', 'bigint', '57'],
          ['fee', 'n integer', 'integer', '58'],
        ]
      if (r.group === 'indexes')
        return [['orders_pk', 'PRIMARY', 'CREATE UNIQUE INDEX orders_pk ON orders(id)']]
      if (r.group === 'partitions') return [['orders_1', 'public', 'DEFAULT']]
    }
    if (r.action === 'objectSource')
      return r.identity === '58' ? 'CREATE FUNCTION fee(n integer) ...' : 'other overload'
    return []
  })
  for (const name of [
    '用户与权限',
    '查询',
    '扩展',
    '事件触发器',
    '物化视图',
    '存储过程',
    '函数',
    '聚合函数',
    '序列',
    '类型',
  ])
    await expect(row(name)).toBeVisible()
  await row('物化视图').click()
  await row('snapshot').click({ button: 'right' })
  await expect(page.locator('.db-menu')).not.toContainText('生成 INSERT')
  await row('函数').click()
  await row('fee(n integer)').click()
  await expect(page.locator('dialog pre')).toContainText('CREATE FUNCTION fee(n integer)')
  await page.keyboard.press('Escape')
  await row('orders').locator('..').locator('.chev').click()
  for (const name of ['字段', '索引', '外键', '触发器', '约束', '分区', 'id'])
    await expect(row(name)).toBeVisible()
  await row('索引').click()
  await row('分区').click()
  await expect(row('orders_1')).toBeVisible()
  await page.getByTitle('刷新连接树').click()
  await expect(row('orders_pk')).toBeVisible()
  await expect(row('fee(n bigint)')).toBeVisible()
})

test('MySQL 目录、分组错误重试、加载更多和收藏按库隔离', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'helios.library',
      JSON.stringify([
        { key: '1', id: 'fixture', db: 'shop', title: '日报', sql: 'SELECT 12' },
        { key: '2', id: 'fixture', db: 'other', title: '外部', sql: 'SELECT 88' },
      ]),
    ),
  )
  let denied = true
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects') return [['t', 'BASE TABLE']]
    if (r.action === 'browse' && r.group === 'events') {
      if (denied) {
        denied = false
        throw Error('无权读取事件')
      }
      return r.offset
        ? [['tick200', 'DISABLED', 'EVERY 1 DAY']]
        : Array.from({ length: 201 }, (_, i) => ['tick' + i, 'DISABLED', 'EVERY 1 DAY'])
    }
    return []
  })
  for (const name of ['存储过程', '函数', '触发器', '事件', '用户与权限'])
    await expect(row(name)).toBeVisible()
  await expect(row('物化视图')).toHaveCount(0)
  await row('查询').click()
  await row('日报.sql').click()
  await expect(page.locator('.cm-content')).toContainText('SELECT 12')
  await expect(row('外部.sql')).toHaveCount(0)
  await row('事件').click()
  await expect(page.locator('.tree')).toContainText('无权读取事件')
  await expect(row('t')).toBeVisible()
  await page.locator('.tree').getByText(/重试/).click()
  await expect(row('tick200')).toHaveCount(0)
  await page
    .locator('.tree')
    .getByText(/加载更多/)
    .click()
  await expect(row('tick200')).toBeVisible()
})

test('跨未展开模式搜索表、字段和函数，清空时保留原路径', async ({ page }) => {
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'findObjects') {
      if (r.term === '总金额')
        return [['archive', 'balances', 'tables', 'numeric', '总金额', null, 'amount']]
      if (r.term === 'tax') return [['archive', 'tax', 'functions', 'n integer', 'integer', '105']]
    }
    return []
  })
  await row('orders').waitFor()
  const search = page.getByLabel('搜索连接与对象')
  await search.fill('总金额')
  await expect(row('balances')).toBeVisible()
  await expect(row('amount')).toBeVisible()
  await search.fill('tax')
  await expect(row('tax(n integer)')).toBeVisible()
  await expect(row('amount')).toHaveCount(0)
  await search.clear()
  await expect(row('orders')).toBeVisible()
  await expect(row('balances')).toHaveCount(0)
})

for (const kind of ['mysql', 'postgres'] as const)
  test(kind + ' 账户权限按库查看，授权只生成带引号的 SQL', async ({ page }) => {
    const row = await workspace(page, kind, (r) => {
      if (r.action === 'objects') return [['orders', 'BASE TABLE']]
      if (r.action === 'accounts') return { accounts: [['reader', 'localhost', '正常']] }
      if (r.action === 'grants') return [['USAGE ON shop']]
      return []
    })
    await row('用户与权限').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('USAGE ON shop')
    await dialog.getByLabel('目标表').fill('order `"s')
    await dialog.getByRole('button', { name: '生成授权 SQL' }).click()
    const editor = page.locator('.cm-content')
    await expect(editor).toContainText(
      kind === 'mysql'
        ? 'GRANT SELECT ON `shop`.`order ``"s` TO `reader`@`localhost`'
        : 'GRANT SELECT ON TABLE "public"."order `""s" TO "reader"',
    )
    await expect(page.locator('dialog')).toHaveCount(0)
  })

test('对象浏览器、对象置顶和编辑结构均保留目标模式', async ({ page }) => {
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'page')
      return { columns: [{ name: 'id', ty: 'integer', pk: true }], rows: [], reason: '', affected: 0 }
    if (r.action === 'objects')
      return [
        ['alpha', 'BASE TABLE'],
        ['orders', 'BASE TABLE', '订单'],
      ]
    if (r.action === 'columns') return [{ name: 'id', ty: 'integer', pk: true, nullable: false }]
    return []
  })
  const menu = page.locator('.db-menu')
  await row('orders').click({ button: 'right' })
  await menu.getByText('置顶对象', { exact: true }).click()
  await expect(page.locator('.tree-row[data-kind=table] .name:not(.sub)').first()).toHaveText('orders')
  await row('public').click({ button: 'right' })
  await menu.getByText('对象浏览器').click({ timeout: 2200 })
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('筛选对象').fill('订单')
  await expect(dialog.getByText('alpha', { exact: true })).toHaveCount(0)
  await dialog.getByText('orders', { exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await row('orders').click({ button: 'right' })
  await menu.getByText('编辑结构').click()
  await expect(dialog).toContainText('integer')
  await dialog.getByLabel('新字段名').fill('total"fee')
  await dialog.getByLabel('字段类型').fill('numeric(9,2)')
  await dialog.getByText('生成变更 SQL').click()
  await expect(page.locator('.cm-content')).toContainText(
    'ALTER TABLE "public"."orders" ADD COLUMN "total""fee" numeric(9,2);',
  )
  await expect(page.getByLabel('选择模式')).toHaveValue('public')
})
test('只读连接允许预览字段与索引，禁止结构及授权变更', async ({ page }) => {
  const row = await workspace(
    page,
    'mysql',
    (r) => {
      if (r.action === 'objects') return [['records', 'BASE TABLE']]
      if (r.action === 'columns') return [{ name: 'id', ty: 'int', pk: true }]
      if (r.action === 'browse') return [['PRIMARY', 'UNIQUE', 'id']]
      if (r.action === 'accounts') return { accounts: [['guest', '%', '正常']], partial: true }
      return []
    },
    true,
  )
  await row('records').click({ button: 'right' })
  const menu = page.locator('.db-menu')
  await expect(menu.getByText('编辑结构')).toHaveCount(0)
  await menu.getByText('预览结构').click({ timeout: 2200 })
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('id')
  await dialog.getByText('索引', { exact: true }).click()
  await expect(dialog).toContainText('PRIMARY')
  await expect(dialog.getByText('生成变更 SQL')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await row('用户与权限').click()
  await expect(dialog).toContainText('登录账号')
  await expect(dialog.getByText('生成授权 SQL')).toHaveCount(0)
})

test('导出表数据走桌面保存窗口，库结构导出包含视图', async ({ page }) => {
  const files: any[] = []
  await page.exposeFunction('captureExport', (file: any) => {
    files.push(file)
    return file.format ? 1234 : true
  })
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects')
      return [
        ['orders', 'BASE TABLE'],
        ['summary', 'VIEW'],
      ]
    if (r.action === 'ddl')
      return r.table.name === 'orders'
        ? 'CREATE TABLE orders(id INT);'
        : 'CREATE VIEW summary AS SELECT id FROM orders;'
    return []
  })
  const menu = page.locator('.db-menu')
  await row('orders').click({ button: 'right' })
  await menu.getByText('导出数据', { exact: true }).click({ timeout: 2200 })
  await page.locator('dialog').getByText('JSON', { exact: true }).click()
  await page.locator('dialog').getByText('保存文件').click()
  await expect(page.getByRole('status')).toContainText('1234')
  expect(files[0]).toMatchObject({
    id: 'fixture',
    database: 'shop',
    table: { name: 'orders', schema: 'shop' },
    format: 'json',
  })
  await row('shop').click({ button: 'right' })
  await menu.getByText('导出结构').click()
  await page.locator('dialog').getByText('保存文件').click()
  await expect.poll(() => files.length).toBe(2)
  expect(files[1].content).toContain('CREATE TABLE orders')
  expect(files[1].content).toContain('CREATE VIEW summary')
})

test('搜索结果打开第二页的表，清空后能定位到原始路径', async ({ page }) => {
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'objects' && r.group === 'tables')
      return r.offset
        ? [['zz_entry', 'BASE TABLE']]
        : Array.from({ length: 201 }, (_, i) => ['sample' + i, 'BASE TABLE'])
    if (r.action === 'findObjects') return [['public', 'zz_entry', 'tables']]
    if (r.action === 'page')
      return { columns: [{ name: 'id', ty: 'int' }], rows: [], reason: '只读', affected: 0 }
    return []
  })
  await row('sample0').waitFor()
  await page.getByLabel('搜索连接与对象').fill('zz_entry')
  await row('zz_entry').click()
  await page.getByTitle('定位当前对象').click()
  await expect(page.locator('.tree-row.selected')).toContainText('zz_entry')
  await expect(row('zz_entry')).toBeInViewport()
  await row('表').click()
  await expect(row('zz_entry')).toBeHidden()
  await page.getByTitle('定位当前对象').click()
  await expect(row('zz_entry')).toBeInViewport()
})
test('选择全部可见库后再检索其他库，迟到结果不能覆盖当前搜索', async ({ page }) => {
  let resume: ((list: string[][]) => void) | undefined
  const row = await workspace(page, 'mysql', (r, db) => {
    if (r.action === 'findObjects') {
      if (r.term === 'slow') return new Promise<string[][]>((resolve) => (resume = resolve))
      if (db === 'other') return [['other', 'report', 'tables']]
    }
    return []
  })
  const input = page.getByLabel('搜索连接与对象')
  await input.fill('slow')
  await expect.poll(() => !!resume).toBe(true)
  await input.fill('report')
  await expect(page.locator('.tree-empty')).toContainText('没有匹配')
  await page.getByLabel('全部可见库').check()
  await expect(row('report')).toBeVisible()
  resume!([['shop', 'slow', 'tables']])
  await expect(row('report')).toBeVisible()
  await expect(row('slow')).toHaveCount(0)
})

test('精简显示平铺库对象，切回分组仍保留表内结构', async ({ page }) => {
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects')
      return [
        ['orders', 'BASE TABLE'],
        ['total', 'VIEW'],
      ]
    if (r.action === 'columns') return [{ name: 'order_id', ty: 'bigint', pk: true }]
    if (r.action === 'browse' && r.group === 'functions') return [['fee', 'int', '']]
    return []
  })
  await row('orders').locator('..').locator('.chev').click()
  await row('order_id').waitFor()
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('精简显示对象').click({ timeout: 2000 })
  await expect(row('表')).toHaveCount(0)
  await expect(row('fee')).toBeVisible()
  await expect(row('total')).toBeVisible()
  await expect(row('order_id')).toBeVisible()
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('分组显示对象').click()
  await expect(row('表')).toBeVisible()
  await expect(row('order_id')).toBeVisible()
})

test('编辑 MySQL 视图的 SQL 保留定义者和安全上下文', async ({ page }) => {
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects') return [['summary', 'VIEW']]
    if (r.action === 'ddl')
      return 'CREATE ALGORITHM=UNDEFINED DEFINER=`reader`@`%` SQL SECURITY INVOKER VIEW `summary` AS SELECT 1 AS n;'
    if (r.action === 'viewDefinition') return 'SELECT 1 AS n'
    return []
  })
  await row('视图').click()
  await row('summary').click({ button: 'right' })
  await page.locator('.db-menu').getByText('编辑视图').click()
  await expect(page.locator('.cm-content')).toContainText(
    'CREATE OR REPLACE ALGORITHM=UNDEFINED DEFINER=`reader`@`%` SQL SECURITY INVOKER VIEW',
  )
})
