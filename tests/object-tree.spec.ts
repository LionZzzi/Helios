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

test('右侧 DDL 直接显示高亮的 PostgreSQL 格式化结果，复制内容与显示一致', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    })
  })
  const source = `create table "public"."orders"(id bigint primary key,note text default 'a,b'::text);`
  const row = await workspace(page, 'postgres', (r, db) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'ddl' && db === 'shop' && r.table.schema === 'public') return source
    return []
  })
  await row('orders').click({ button: 'right' })
  await page.getByText('查看 DDL', { exact: true }).click()
  const panel = page.getByRole('complementary', { name: '查看 DDL' })
  const ddl = panel.getByLabel('DDL 内容')
  await expect(panel).toContainText('开发 / shop / public')
  await expect(ddl).toHaveAttribute('aria-readonly', 'true')
  await expect(ddl).toHaveAttribute('contenteditable', 'false')
  await expect(ddl.locator('.cm-line')).toHaveCount(4)
  await expect(ddl).toContainText('CREATE TABLE "public"."orders"')
  const keyword = ddl.getByText('CREATE', { exact: true })
  await expect(keyword).toBeVisible()
  expect(await keyword.evaluate((el) => getComputedStyle(el).color)).not.toBe(
    await ddl.evaluate((el) => getComputedStyle(el).color),
  )
  await expect(panel.getByRole('button', { name: /格式化|原文/ })).toHaveCount(0)
  const displayed = (await ddl.locator('.cm-line').allTextContents()).join('\n')
  await panel.getByTitle('复制 DDL').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied'))).toBe(displayed)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('连续查看 DDL 时忽略旧响应，读取失败可重试，格式化失败保留原文', async ({ page }) => {
  let finish: (source: string) => void
  let attempts = 0
  const source = "CREATE TABLE orders (note text DEFAULT 'unfinished);"
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects')
      return [
        ['customers', 'BASE TABLE'],
        ['orders', 'BASE TABLE'],
      ]
    if (r.action === 'ddl') {
      if (r.table.name === 'customers') return new Promise<string>((resolve) => (finish = resolve))
      if (!attempts++) throw Error('没有读取该对象的权限')
      return source
    }
    return []
  })
  const panel = page.getByRole('complementary', { name: '查看 DDL' })
  await row('customers').click({ button: 'right' })
  await page.getByText('查看 DDL', { exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('正在读取')
  await row('orders').click({ button: 'right' })
  await page.getByText('查看 DDL', { exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('没有读取该对象的权限')
  await expect(panel.getByTitle('复制 DDL')).toBeDisabled()
  finish!('CREATE TABLE customers (id INT);')
  await panel.getByText('重试').click()
  await expect(panel.getByRole('status')).toContainText('已显示原文')
  await expect(panel.getByLabel('DDL 内容')).toHaveText(source)
  await expect(panel.getByTitle('复制 DDL')).toBeEnabled()
  await panel.getByTitle('关闭侧栏').click()
  await expect(panel).toBeHidden()
})

test('生成 SQL 二级菜单按右键目标创建查询草稿，不执行语句', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  let executions = 0
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'columns')
      return [{ name: 'id', pk: true }, { name: 'amount' }, { name: 'total', generated: true }]
    if (r.action === 'query') executions++
    return []
  })
  const menu = page.locator('.db-menu')
  const trigger = menu.getByRole('button', { name: '生成 SQL' })
  const submenu = menu.getByRole('menu', { name: '生成 SQL' })
  const templates = {
    SELECT: ['SELECT * FROM "public"."orders" LIMIT 100;'],
    INSERT: ['INSERT INTO "public"."orders" ("id", "amount")', 'VALUES (?, ?);'],
    UPDATE: ['UPDATE "public"."orders" SET "amount" = ?', 'WHERE "id" = ?;'],
    DELETE: ['DELETE FROM "public"."orders" WHERE "id" = ?;'],
  }
  for (const [action, lines] of Object.entries(templates)) {
    await row('orders').click({ button: 'right' })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(submenu).toBeHidden()
    await trigger.hover()
    await expect(submenu).toBeInViewport({ ratio: 1 })
    await expect(submenu.getByRole('menuitem')).toHaveText(Object.keys(templates))
    await submenu.getByRole('menuitem', { name: action }).click()
    await expect(menu).toBeHidden()
    await expect(page.locator('.query:visible .cm-content .cm-line')).toHaveText(lines)
    await expect(page.locator('.query:visible').getByLabel('选择模式')).toHaveValue('public')
  }
  expect(executions).toBe(0)
})

test('生成 SQL 子菜单在边缘向左展开，支持方向键和逐级关闭', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 })
  const row = await workspace(page, 'mysql', (r) =>
    r.action === 'objects' ? [['items', 'BASE TABLE']] : [],
  )
  await row('items').evaluate((el) =>
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 870, clientY: 550 })),
  )
  const menu = page.locator('.db-menu')
  const trigger = menu.getByRole('button', { name: '生成 SQL' })
  const submenu = menu.getByRole('menu', { name: '生成 SQL' })
  await trigger.click()
  await expect(submenu).toBeInViewport({ ratio: 1 })
  expect((await submenu.boundingBox())!.x).toBeLessThan((await menu.boundingBox())!.x)
  await expect(submenu.getByText('SELECT')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(submenu.getByText('INSERT')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(submenu).toBeHidden()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(submenu.getByText('SELECT')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(submenu).toBeHidden()
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
})

async function expectSelectOnly(page: Page) {
  const menu = page.locator('.db-menu')
  await menu.getByRole('button', { name: '生成 SQL' }).click()
  await expect(menu.getByRole('menuitem')).toHaveText(['SELECT'])
}

test('MySQL 系统视图只出现在视图下，菜单不生成写入语句', async ({ page }) => {
  const row = await workspace(page, 'mysql', (r) =>
    r.action === 'objects' ? [['TABLES', 'SYSTEM VIEW']] : [],
  )
  await row('视图').waitFor()
  await expect(row('TABLES')).toBeHidden()
  await row('视图').click()
  await row('TABLES').click({ button: 'right' })
  await expectSelectOnly(page)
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
  await expectSelectOnly(page)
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
  await expect(dialog).toHaveCount(0)
  const structure = page.getByRole('region', { name: '表结构' })
  await expect(structure.getByLabel('字段类型 id')).toHaveValue('integer')
  await expect(page.locator('.tab.active')).toContainText('结构 · orders@shop.public')
  await structure.getByText('新增字段').click()
  await structure.getByLabel('新字段名').fill('total"fee')
  await structure.getByLabel('字段类型', { exact: true }).fill('numeric(9,2)')
  await expect(structure.getByLabel('变更 SQL')).toContainText('ADD COLUMN "total""fee" numeric(9,2)')
  await structure.getByText('查看数据').click()
  await expect(page.locator('.grid-view')).toBeVisible()
  await page.getByRole('button', { name: '表结构' }).click()
  await expect(page.locator('.tab')).toHaveCount(2)
  await expect(structure.getByLabel('新字段名')).toHaveValue('total"fee')
  await structure.getByText('生成变更 SQL').click()
  await expect(dialog).toHaveCount(0)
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
  await expectSelectOnly(page)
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

test('预览转到独立结构页，跨分类编辑并按顺序预览，重置和关闭在页内确认', async ({ page }) => {
  const writes: string[] = []
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'columns') {
      const columns = [
        { name: 'id', ty: 'bigint', pk: true, nullable: false },
        { name: 'note', ty: 'character varying(32)', nullable: true },
      ]
      return r.structure ? { columns, comment: '订单', view: false } : columns
    }
    if (r.action === 'browse' && r.group === 'indexes')
      return [
        ['orders_pkey', 'PRIMARY', 'id'],
        ['idx_old', 'btree', 'note'],
      ]
    if (r.action === 'browse' && r.group === 'foreignKeys')
      return [['customer_fk', 'customers', 'customer_id → id']]
    if (r.action === 'ddl') return 'create table orders(id bigint primary key);'
    if (r.action === 'query' || r.action === 'commit') writes.push(r.action)
    return []
  })
  await row('orders').click({ button: 'right' })
  await page.locator('.db-menu').getByText('预览结构').click()
  await page.getByRole('dialog').getByText('编辑结构').click()
  const editor = page.getByRole('region', { name: '表结构' })
  const button = (name: string) => editor.getByRole('button', { name, exact: true })
  const preview = editor.getByLabel('变更 SQL')
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(editor.getByLabel('表注释')).toHaveValue('订单')
  await expect(button('生成变更 SQL')).toBeDisabled()
  await button('索引').click()
  await expect(editor.getByTitle('主键索引')).toBeDisabled()
  await editor.getByTitle('删除索引 idx_old').click()
  await button('新增索引').click()
  await editor.getByLabel('索引名').fill('idx_new')
  await editor.getByLabel('唯一').check()
  await editor.getByTitle('添加索引字段').click()
  await editor.getByLabel('索引字段 2').selectOption({ label: 'note' })
  await button('字段').click()
  await editor.getByLabel('字段名 note').fill('memo')
  await editor.getByLabel('长度或精度 memo').fill('120')
  await editor.getByLabel('非空 memo').check()
  await editor.getByLabel('表名', { exact: true }).fill('new_orders')
  const sql = [
    'DROP INDEX "public"."idx_old";',
    'ALTER TABLE "public"."orders" RENAME COLUMN "note" TO "memo";',
    'ALTER TABLE "public"."orders" ALTER COLUMN "memo" TYPE character varying(120);',
    'ALTER TABLE "public"."orders" ALTER COLUMN "memo" SET NOT NULL;',
    'CREATE UNIQUE INDEX "idx_new" ON "public"."orders" ("id", "memo");',
    'ALTER TABLE "public"."orders" RENAME TO "new_orders";',
  ].join('\n')
  await expect(preview).toHaveText(sql)
  await editor.getByTitle('删除字段 memo').click()
  await expect(button('生成变更 SQL')).toBeDisabled()
  await expect(editor.getByRole('alert')).toContainText('选择有效字段')
  await editor.getByTitle('恢复字段 memo').click()
  await expect(preview).toHaveText(sql)
  await button('外键').click()
  await expect(editor).toContainText('customer_fk')
  await button('DDL').click()
  await expect(editor.getByLabel('DDL 内容')).toContainText('CREATE TABLE')
  await editor.getByTitle('收起 SQL 预览').click()
  await expect(preview).toBeHidden()
  await editor.getByTitle('展开 SQL 预览').click()
  await expect(preview).toHaveText(sql)
  await button('索引').click()
  await expect(editor.getByLabel('索引名')).toHaveValue('idx_new')
  await expect(editor.getByLabel('索引字段 2').locator('option:checked')).toHaveText('memo')
  await page.keyboard.press('F5')
  await expect(preview).toHaveText(sql)
  await row('orders').click({ button: 'right' })
  await page.locator('.db-menu').getByText('编辑结构').click()
  await expect(page.locator('.tab')).toHaveCount(1)
  await expect(page.locator('.tab .dirty')).toBeVisible()
  await page.getByTitle('关闭标签', { exact: true }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
  await button('取消').click()
  await expect(preview).toHaveText(sql)
  await button('重置').click()
  await button('重置变更').click()
  await expect(editor).toContainText('暂无变更')
  await expect(page.locator('.tab .dirty')).toHaveCount(0)
  await editor.getByLabel('表名', { exact: true }).fill('renamed')
  await page.getByTitle('关闭标签', { exact: true }).click()
  await button('丢弃并关闭').click()
  await expect(editor).toBeHidden()
  expect(writes).toEqual([])
})

test('MySQL 结构读取可重试，保留字段的原始属性，长表新增自动滚动并聚焦', async ({ page }) => {
  let attempts = 0
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    if (r.action === 'columns') {
      if (!attempts++) throw Error('读取结构失败')
      return {
        view: false,
        columns: [
          { name: 'note', ty: 'varchar(16)', nullable: false, default: "a'b", comment: '备注' },
          { name: 'other', ty: 'int', nullable: true },
          ...Array.from({ length: 24 }, (_, i) => ({ name: 'col_' + i, ty: 'int', nullable: true })),
        ],
        mysqlDdl:
          "CREATE TABLE `orders` (\n  `note` varchar(16) COLLATE utf8mb4_bin NOT NULL DEFAULT 'a''b' COMMENT '备注',\n  `other` int DEFAULT NULL /*!80023 INVISIBLE */\n);",
      }
    }
    return []
  })
  await page.setViewportSize({ width: 880, height: 560 })
  await row('orders').click({ button: 'right' })
  await page.locator('.db-menu').getByText('编辑结构').click()
  const editor = page.getByRole('region', { name: '表结构' })
  await expect(editor.getByRole('alert')).toContainText('读取结构失败')
  await editor.getByText('重试').click()
  await expect(editor.getByLabel('字段类型 other')).toBeDisabled()
  await editor.getByLabel('长度或精度 note').fill('128')
  await expect(editor.getByLabel('变更 SQL')).toHaveText(
    "ALTER TABLE `shop`.`orders` MODIFY COLUMN `note` varchar(128) COLLATE utf8mb4_bin NOT NULL DEFAULT 'a''b' COMMENT '备注';",
  )
  await editor.getByLabel('显示密度').selectOption('compact')
  await editor.getByLabel('搜索字段').fill('备注')
  await expect(editor.locator('tbody tr')).toHaveCount(1)
  await editor.getByText('新增字段').click()
  const name = editor.getByLabel('新字段名')
  await expect(name).toBeFocused()
  await expect(name).toBeInViewport()
  await name.fill('NOTE')
  await expect(editor.getByRole('alert')).toContainText('字段名重复')
  await name.fill('new`name')
  await editor.getByLabel('字段类型', { exact: true }).fill('int')
  await expect(editor.getByLabel('变更 SQL')).toContainText('ADD COLUMN `new``name` int;')
  await expect(page.locator('dialog')).toHaveCount(0)
  expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
})

for (const view of [true, false])
  test((view ? '视图' : '只读连接') + '从数据页打开表结构只显示可查看的内容', async ({ page }) => {
    const row = await workspace(
      page,
      'mysql',
      (r) => {
        const columns = [{ name: 'id', ty: 'integer' }]
        if (r.action === 'objects') return [['orders', view ? 'VIEW' : 'BASE TABLE']]
        if (r.action === 'columns') return { columns, view }
        if (r.action === 'page') return { columns, rows: [], reason: '仅可浏览', affected: 0 }
        return []
      },
      !view,
    )
    if (view) await row('视图').click()
    await row('orders').click()
    await page.getByRole('button', { name: '表结构' }).click()
    const editor = page.getByRole('region', { name: '表结构' })
    await expect(editor.getByLabel('字段名 id')).toBeDisabled()
    await expect(editor.getByLabel('表名', { exact: true })).toBeDisabled()
    await expect(editor.getByText('新增字段')).toHaveCount(0)
    await expect(editor.getByText('生成变更 SQL')).toHaveCount(0)
    await expect(editor.getByText('索引', { exact: true })).toHaveCount(view ? 0 : 1)
    await expect(page.locator('dialog')).toHaveCount(0)
  })

for (const kind of ['mysql', 'postgres'] as const)
  test(kind + ' 表结构的类型下拉按方言筛选，支持搜索、键盘和手动输入', async ({ page }) => {
    const pg = kind === 'postgres'
    const row = await workspace(page, kind, (r) => {
      if (r.action === 'objects') return [['orders', 'BASE TABLE']]
      if (r.action === 'columns')
        return {
          view: false,
          columns: [{ name: 'note', ty: pg ? 'character varying(64)' : 'varchar(64)', nullable: true }],
          mysqlDdl: pg
            ? null
            : 'CREATE TABLE `orders` (\n  `note` varchar(64) COLLATE utf8mb4_bin DEFAULT NULL\n);',
        }
      return []
    })
    await row('orders').click({ button: 'right' })
    await page.locator('.db-menu').getByText('编辑结构').click()
    const editor = page.getByRole('region', { name: '表结构' })
    const picker = editor.getByRole('combobox', { name: '字段类型 note' })
    const length = editor.getByLabel('长度或精度 note')
    const menu = page.getByRole('listbox', { name: '数据类型' })
    const option = (name: string) => menu.getByRole('option', { name, exact: true })
    const sql = editor.getByLabel('变更 SQL')
    await editor.getByTitle('选择数据类型 note').click()
    await expect(picker).toHaveAttribute('aria-expanded', 'true')
    await expect(option(pg ? 'character varying' : 'varchar')).toHaveAttribute('aria-selected', 'true')
    await expect(option(pg ? 'datetime' : 'jsonb')).toHaveCount(0)
    await expect(option(pg ? 'uuid' : 'int unsigned')).toHaveCount(1)
    await expect(option('serial')).toHaveCount(0)
    await picker.fill(pg ? '时间戳' : '无符号')
    await expect(option(pg ? 'timestamptz' : 'bigint unsigned')).toBeVisible()
    await expect(editor).toContainText('暂无变更')
    await picker.press('Escape')
    await expect(menu).toBeHidden()
    await expect(picker).toHaveValue(pg ? 'character varying' : 'varchar')
    await expect(length).toHaveValue('64')
    await picker.click()
    await option(pg ? 'jsonb' : 'int').click()
    await expect(menu).toHaveCount(0)
    await expect(length).toHaveValue('')
    await expect(length).toBeDisabled()
    await expect(sql).toContainText(
      pg ? 'ALTER COLUMN "note" TYPE jsonb;' : 'MODIFY COLUMN `note` int NULL;',
    )
    await picker.press('ArrowDown')
    await picker.fill(pg ? 'timest' : 'date')
    await picker.press('ArrowDown')
    await picker.press('Enter')
    await expect(picker).toHaveValue(pg ? 'timestamptz' : 'datetime')
    await expect(length).toBeEnabled()
    await length.fill('3')
    await expect(sql).toContainText(pg ? 'timestamptz(3)' : 'datetime(3)')
    await picker.click()
    await option(pg ? 'timestamp with time zone' : 'varchar').click()
    await expect(sql).toContainText(pg ? 'timestamp(3) with time zone' : 'varchar(255) COLLATE utf8mb4_bin')
    await page.setViewportSize({ width: 880, height: 560 })
    await editor.getByText('新增字段').click()
    await editor.getByLabel('新字段名').fill('state')
    const added = editor.getByRole('combobox', { name: '字段类型', exact: true })
    await added.click()
    await expect(menu).toBeInViewport({ ratio: 1 })
    await expect(option('serial')).toHaveCount(pg ? 1 : 0)
    await option(pg ? 'text[]' : 'enum').click()
    if (!pg) {
      await expect(editor.getByRole('alert')).toContainText('可选值')
      await editor.getByLabel('长度或精度 state').fill("'new','done'")
    }
    await expect(sql).toContainText(
      pg ? 'ADD COLUMN "state" text[];' : "ADD COLUMN `state` enum('new','done');",
    )
    await added.fill(pg ? 'public.status_code' : 'decimal(9,2)')
    await added.press('Tab')
    await expect(menu).toHaveCount(0)
    await expect(sql).toContainText(
      pg ? 'ADD COLUMN "state" public.status_code;' : 'ADD COLUMN `state` decimal(9,2);',
    )
    await expect(page.locator('dialog')).toHaveCount(0)
  })
