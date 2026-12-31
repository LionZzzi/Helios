import { test, expect } from '@playwright/test'
import { workspace } from './tree-session'

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

for (const kind of ['mysql', 'postgres'] as const)
  test(kind + ' 用户与权限保留草稿，点击应用后在当前页直接执行', async ({ page }) => {
    const executed: string[] = []
    const row = await workspace(page, kind, (r) => {
      if (r.action === 'objects') return [['orders', 'BASE TABLE']]
      if (r.action === 'accounts')
        return {
          accounts:
            kind === 'mysql'
              ? [
                  ['admin', '%', '正常'],
                  ['reader', 'localhost', '正常'],
                ]
              : [
                  ['admin', '', '可登录'],
                  ['reader', '', '不可登录'],
                ],
        }
      if (r.action === 'grants') return [[r.name + ' · USAGE ON shop']]
      if (r.action === 'accessMatrix')
        return [
          [
            'order `"s',
            'BASE TABLE',
            executed.length ? (kind === 'mysql' ? "'reader'@'localhost'" : 'reader') : null,
            executed.length ? 'SELECT' : null,
            'NO',
          ],
        ]
      if (r.action === 'query') executed.push(r.sql)
      return []
    })
    await row('用户与权限').click()
    const panel = page.getByRole('region', { name: '用户与权限' })
    const tab = page.getByRole('tab', { name: /用户与权限/ })
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('.tree-row.selected')).toHaveText('用户与权限')
    await panel.getByLabel('搜索用户').fill('read')
    await expect(panel.getByRole('table')).toHaveCount(0)
    await panel.getByRole('button', { name: /reader/ }).click()
    await panel.getByRole('button', { name: '授权明细' }).click()
    await expect(panel).toContainText('reader · USAGE ON shop')
    await panel.getByRole('button', { name: '对象权限' }).click()
    await panel.getByLabel('order `"s SELECT').check()
    const sql =
      kind === 'mysql'
        ? 'GRANT SELECT ON `shop`.`order ``"s` TO `reader`@`localhost`;'
        : 'GRANT SELECT ON TABLE "public"."order `""s" TO "reader";'
    await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(sql)
    await page.getByTitle('新建查询 (⌘T)').click()
    const editor = page.locator('.cm-content')
    await expect(panel).toBeHidden()
    await page.locator('.tree .root').click({ button: 'right' })
    await page.locator('.db-menu').getByText('用户与权限').click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByLabel('搜索用户')).toHaveValue('read')
    await expect(panel.getByLabel('order `"s SELECT')).toBeChecked()
    await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(sql)
    expect(executed).toEqual([])
    await panel.getByRole('button', { name: '应用变更' }).click()
    await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveCount(0)
    await expect(panel.getByLabel('order `"s SELECT')).toBeChecked()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(panel.getByLabel('搜索用户')).toHaveValue('read')
    await row('用户与权限').click()
    await expect(page.getByRole('tab')).toHaveCount(2)
    await tab.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: '标签页操作' })
    await expect(menu.getByText('复制 SQL')).toHaveCount(0)
    await expect(menu.getByText('重命名标签页')).toHaveCount(0)
    await menu.getByText('关闭标签页', { exact: true }).click()
    await expect(tab).toHaveCount(0)
    await expect(editor).toBeVisible()
    expect(executed).toEqual([sql])
  })

test('PostgreSQL 角色按对象合并授权，切库后忽略旧响应，撤销 SQL 使用当前库和模式', async ({ page }) => {
  let finish: (rows: string[][]) => void
  const submitted: unknown[] = []
  const row = await workspace(page, 'postgres', (r, db) => {
    if (r.action === 'query') submitted.push({ ...r, db })
    if (r.action === 'accounts')
      return {
        accounts: [
          ['reader', '', '可登录 · 可建库'],
          ['audit', '', '不可登录'],
        ],
      }
    if (r.action !== 'grants') return []
    if (db === 'other') return [['模式 · archive · USAGE']]
    if (r.name === 'audit') return new Promise<string[][]>((resolve) => (finish = resolve))
    return [
      ['成员 · report'],
      ['表或视图 · public."order · items" · SELECT'],
      ['表或视图 · public."order · items" · UPDATE'],
    ]
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  const rows = panel.locator('tbody tr')
  await expect(panel.getByText('可建库', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: '授权明细' }).click()
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('report')
  await panel.getByLabel('筛选授权').fill('update')
  await expect(rows).toHaveCount(1)
  await expect(rows.locator('code')).toHaveText(['public."order · items"', 'SELECT', 'UPDATE'])
  await panel.getByLabel('筛选授权').clear()
  await panel.getByRole('button', { name: /audit/ }).click()
  await expect.poll(() => !!finish).toBe(true)
  await panel.getByLabel('查看授权的数据库').selectOption('other')
  await expect(rows).toContainText(['archive'])
  finish!([['模式 · stale · USAGE']])
  await expect(rows).toContainText(['archive'])
  await expect(panel).not.toContainText('stale')
  await panel.getByRole('button', { name: '对象权限' }).click()
  await panel.getByText('手动指定表').click()
  await panel.getByText('撤销', { exact: true }).click()
  await panel.getByLabel('目标模式').fill('archive')
  await panel.getByLabel('目标表').fill('orders')
  await panel.getByLabel('权限', { exact: true }).selectOption('UPDATE')
  await panel.getByText('应用变更', { exact: true }).click()
  await expect(panel.getByLabel('选择授权模式')).toHaveValue('archive')
  await expect(panel.getByLabel('查看授权的数据库')).toHaveValue('other')
  expect(submitted).toEqual([
    expect.objectContaining({
      sql: 'REVOKE UPDATE ON TABLE "archive"."orders" FROM "audit";',
      schema: 'archive',
      db: 'other',
      confirmed: true,
    }),
  ])
  await expect(page.getByRole('tab')).toHaveCount(1)
})

test('MySQL 显示跨库授权，特殊语句保留原文，刷新后按用户名与主机保留选择', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => sessionStorage.setItem('copied', text) },
    })
  })
  const lines = [
    "GRANT SELECT, UPDATE ON `other`.`order``items` TO 'reader'@'%' WITH GRANT OPTION",
    "GRANT 'audit'@'%' TO 'reader'@'%'",
    "GRANT SELECT (price, id) ON shop.orders TO 'reader'@'%'",
  ]
  let reads = 0
  const submitted: string[] = []
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'query') submitted.push(r.sql)
    if (r.action === 'accounts')
      return {
        accounts: [
          ['reader', 'localhost', '正常'],
          ['reader', '%', submitted.length ? '正常' : '已锁定'],
          ...(submitted.length > 1 ? [['new`user', 'localhost', '已锁定']] : []),
        ],
      }
    if (r.action === 'grants' && r.host === '%') {
      reads++
      return lines.map((line) => [line])
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await panel.getByRole('button', { name: '授权明细' }).click()
  await expect(panel).toContainText('没有可见的直接授权')
  await panel.getByRole('button', { name: /reader@%/ }).click()
  const rows = panel.locator('tbody tr')
  await expect(rows).toHaveCount(3)
  await expect(rows.first().locator('code')).toHaveText([
    '`other`.`order``items`',
    'SELECT',
    'UPDATE',
    'GRANT OPTION',
  ])
  await expect(rows.nth(1)).toContainText('所属角色')
  await expect(rows.last()).toContainText(lines[2])
  await panel.getByTitle('查看原文').click()
  await expect(panel.getByLabel('授权原文')).toHaveText(lines.join('\n'))
  await panel.getByTitle('复制授权').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied'))).toBe(lines.join('\n'))
  await page.keyboard.press('F5')
  await expect.poll(() => reads).toBe(2)
  await panel.getByRole('button', { name: '登录状态' }).click()
  await panel.getByText('应用变更', { exact: true }).click()
  await expect(panel.locator('.identity')).toContainText('正常')
  expect(submitted).toEqual(['ALTER USER `reader`@`%` ACCOUNT UNLOCK;'])
  await panel.getByRole('button', { name: '新建用户' }).click()
  await panel.getByLabel('新账号名称').fill('new`user')
  await expect(panel.getByLabel('新账号 SQL')).toHaveText(
    'CREATE USER `new``user`@`localhost` ACCOUNT LOCK;',
  )
  await panel.getByText('应用变更', { exact: true }).click()
  await expect(panel.locator('.identity')).toContainText('new`user@localhost')
  await expect(panel.locator('.identity')).toContainText('已锁定')
  expect(submitted[1]).toBe('CREATE USER `new``user`@`localhost` ACCOUNT LOCK;')
  await expect(page.getByRole('tab')).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('权限在后台应用期间阻止重复提交，成功后自动刷新并记录历史', async ({ page }) => {
  let finish: () => void
  let writes = 0
  let executed = false
  let reads = 0
  const row = await workspace(page, 'mysql', async (r) => {
    if (r.action === 'accounts') return { accounts: [['reader', '%', '正常']] }
    if (r.action === 'accessMatrix') {
      reads++
      return [['orders', 'BASE TABLE', executed ? "'reader'@'%'" : null, executed ? 'SELECT' : null, 'NO']]
    }
    if (r.action === 'query') {
      writes++
      await new Promise<void>((resolve) => (finish = resolve))
      executed = true
      return { sets: [] }
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect(panel.getByLabel('orders SELECT')).not.toBeChecked()
  await panel.getByLabel('orders SELECT').check()
  await panel.getByRole('button', { name: '应用变更', exact: true }).click()
  await expect(panel.getByText('应用中…')).toBeDisabled()
  await expect(panel.getByTitle('重置全部变更')).toBeDisabled()
  await panel.getByText('应用中…').dispatchEvent('click')
  await page.keyboard.press('F5')
  await page.keyboard.press('Meta+w')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => !!finish).toBe(true)
  expect(executed).toBe(false)
  expect(reads).toBe(1)
  finish!()
  await expect.poll(() => reads).toBe(2)
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeDisabled()
  await expect(page.getByRole('tab')).toHaveCount(1)
  expect(writes).toBe(1)
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('helios.history') ?? '[]'))
  expect(history).toEqual([
    expect.objectContaining({ sql: 'GRANT SELECT ON `shop`.`orders` TO `reader`@`%`;', error: '' }),
  ])
})

test('含生产库的连接必须先在权限页确认，取消后仍可修改草稿', async ({ page }) => {
  const writes: unknown[] = []
  const row = await workspace(
    page,
    'postgres',
    (r, db) => {
      if (r.action === 'accounts') return { accounts: [['reader', '', '可登录']] }
      if (r.action === 'accessMatrix') return [['orders', 'BASE TABLE', null, null, null]]
      if (r.action === 'query') writes.push({ ...r, db })
      return []
    },
    false,
    ['other'],
  )
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await panel.getByLabel('orders SELECT').check()
  await panel.getByRole('button', { name: '应用变更', exact: true }).click()
  const warning = panel.getByRole('alert')
  await expect(warning).toContainText('开发 / shop')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await warning.getByText('取消').click()
  await panel.getByLabel('orders INSERT').check()
  await panel.getByRole('button', { name: '应用变更', exact: true }).click()
  expect(writes).toEqual([])
  await warning.getByText('确认生产操作').click()
  await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveCount(0)
  expect(writes).toEqual([
    expect.objectContaining({
      db: 'shop',
      schema: 'public',
      confirmed: true,
      production: true,
      sql: 'GRANT SELECT, INSERT ON TABLE "public"."orders" TO "reader";',
    }),
  ])
})

test('批量授权部分成功后按表级授权核对，重试只提交剩余项', async ({ page }) => {
  const writes: string[] = []
  const user = "'reader'@'%'"
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts') return { accounts: [['reader', '%', '正常']] }
    if (r.action === 'accessSources') return { global: [[user, 'UPDATE', 'NO']] }
    if (r.action === 'accessMatrix')
      return [
        ['orders', 'BASE TABLE', writes.length ? user : null, writes.length ? 'SELECT' : null, 'NO'],
        [
          'details',
          'BASE TABLE',
          writes.length > 1 ? user : null,
          writes.length > 1 ? 'UPDATE' : null,
          'NO',
        ],
      ]
    if (r.action === 'query') {
      writes.push(r.sql)
      if (writes.length === 1) throw Error('UPDATE command denied')
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await panel.getByLabel('仅表级', { exact: true }).check()
  await panel.getByLabel('orders SELECT').check()
  await panel.getByLabel('details UPDATE').check()
  await panel.getByLabel('仅表级', { exact: true }).uncheck()
  const apply = panel.getByRole('button', { name: '应用变更', exact: true })
  await apply.click()
  await expect(panel.getByRole('alert')).toContainText('UPDATE command denied')
  const remaining = 'GRANT UPDATE ON `shop`.`details` TO `reader`@`%`;'
  await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(remaining)
  await expect(panel.getByRole('alert')).toContainText('1 项已生效，剩余 1 项')
  await expect(panel.getByLabel('查看授权的数据库')).toBeDisabled()
  expect(writes).toEqual(['GRANT SELECT ON `shop`.`orders` TO `reader`@`%`;\n' + remaining])
  await apply.click()
  await expect(panel.getByLabel('查看授权的数据库')).toBeEnabled()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(writes).toHaveLength(2)
  expect(writes[1]).toBe(remaining)
})

test('手动授权出错时保留输入，成功后仍保留未提交的矩阵改动', async ({ page }) => {
  const writes: string[] = []
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts') return { accounts: [['reader', 'localhost', '正常']] }
    if (r.action === 'accessMatrix') return [['orders', 'BASE TABLE', null, null, null]]
    if (r.action === 'query') {
      writes.push(r.sql)
      if (writes.length === 1) throw Error('目标表不存在')
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await panel.getByLabel('orders SELECT').check()
  await panel.getByText('手动指定表').click()
  await panel.getByLabel('目标表').fill('missing')
  await panel.getByRole('button', { name: '应用变更', exact: true }).click()
  await expect(panel.getByRole('alert')).toContainText('目标表不存在')
  await expect(panel.getByLabel('目标表')).toHaveValue('missing')
  await panel.getByLabel('目标表').fill('item`s')
  await panel.getByRole('button', { name: '应用变更', exact: true }).click()
  await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(
    'GRANT SELECT ON `shop`.`orders` TO `reader`@`localhost`;',
  )
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeEnabled()
  expect(writes).toEqual([
    'GRANT SELECT ON `shop`.`missing` TO `reader`@`localhost`;',
    'GRANT SELECT ON `shop`.`item``s` TO `reader`@`localhost`;',
  ])
})

test('权限页在窄窗口可以切换账号、重试和恢复，断开后随连接关闭', async ({ page }) => {
  let fail = true
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts')
      return {
        accounts: [
          ['alpha', '%', '正常'],
          ['beta', 'localhost', '已锁定'],
        ],
      }
    if (r.action === 'accessMatrix') {
      if (fail) {
        fail = false
        throw Error('无法读取授权')
      }
      return [
        ['orders', 'BASE TABLE', "'alpha'@'%'", 'SELECT', 'NO'],
        ['orders', 'BASE TABLE', "'beta'@'localhost'", 'INSERT', 'NO'],
      ]
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect(panel.getByRole('alert')).toContainText('无法读取授权')
  await panel.getByText('重试').click()
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await page.setViewportSize({ width: 880, height: 560 })
  await page.getByTitle('SQL 库 (⌘⇧L)').click()
  await panel.getByLabel('选择账号').selectOption({ label: 'beta@localhost' })
  await expect(panel.getByLabel('orders INSERT')).toBeChecked()
  await expect(panel.getByLabel('orders SELECT')).not.toBeChecked()
  await page.locator('main').evaluate(async (main) => {
    const transitions = main.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition)
    await Promise.allSettled(transitions.map((a) => a.finished))
  })
  const name = panel.getByRole('button', { name: 'orders', exact: true })
  const x = (await name.boundingBox())!.x
  await panel.locator('.matrix-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await expect(panel.getByLabel('orders TRIGGER')).toBeInViewport({ ratio: 1 })
  expect((await name.boundingBox())!.x).toBe(x)
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeInViewport({ ratio: 1 })
  await page.reload()
  await expect(panel).toContainText('连接已断开')
  expect(await page.evaluate(() => localStorage.getItem('helios.workspace'))).not.toContain('beta')
  await panel.getByText('重新连接').click()
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await page.locator('.tree .root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('断开连接').click()
  await expect(page.getByRole('tab', { name: /用户与权限/ })).toHaveCount(0)
})

test('MySQL 全局授权覆盖可见的表和视图，两种视角和筛选共用授权结果', async ({ page }) => {
  const ops = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER']
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts')
      return {
        accounts: [
          ['root', '%', '正常'],
          ['root', 'localhost', '正常'],
        ],
      }
    if (r.action === 'accessMatrix')
      return [
        ['orders', 'BASE TABLE', null, null, null],
        ['summary', 'VIEW', null, null, null],
      ]
    if (r.action === 'accessSources') return { global: ops.map((op) => ["'root'@'%'", op, 'YES']) }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  const table = panel.getByRole('table')
  await expect(panel.getByRole('button', { name: /root@%/ })).toContainText('2')
  await expect(panel.getByRole('button', { name: /root@localhost/ })).toContainText('0')
  await expect(panel).toContainText('来自全局 (*.*)')
  await panel.getByLabel('仅看已授权').check()
  await expect(table.getByRole('checkbox', { checked: true, disabled: true })).toHaveCount(10)
  await expect(table.getByLabel('可转授权')).toHaveCount(10)
  await expect(table.getByLabel('summary TRIGGER')).toHaveCount(0)
  await table.getByLabel('orders SELECT').dispatchEvent('change')
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeDisabled()
  await table.getByRole('button', { name: 'orders', exact: true }).click()
  await expect(panel).toContainText('1 个已授权用户')
  await expect(table.getByLabel('root@% SELECT')).toBeChecked()
  await expect(table.getByLabel('root@localhost SELECT')).not.toBeChecked()
  await panel.getByLabel('仅表级', { exact: true }).check()
  await expect(table.getByLabel('root@% SELECT')).not.toBeChecked()
  await expect(panel).toContainText('0 个已授权用户')
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeDisabled()
})

test('MySQL 合并库级和登录角色授权并去重，表级编辑只生成明确的表授权变更', async ({ page }) => {
  const user = "'reader'@'%'"
  const role = "'viewer'@'%'"
  const nested = "'nested'@'%'"
  const inactive = "'writer'@'%'"
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts')
      return {
        accounts: [
          ['reader', '%', '正常'],
          ['viewer', '%', '已锁定'],
          ['nested', '%', '已锁定'],
          ['writer', '%', '已锁定'],
        ],
      }
    if (r.action === 'accessMatrix')
      return [
        ['orders', 'BASE TABLE', user, 'SELECT', 'NO'],
        ['orders', 'BASE TABLE', nested, 'UPDATE', 'NO'],
        ['orders', 'BASE TABLE', inactive, 'DELETE', 'NO'],
        ['summary', 'VIEW', null, null, null],
      ]
    if (r.action === 'accessSources')
      return {
        database:
          r.schema === 'shop'
            ? [
                [user, 'SELECT', 'YES'],
                [role, 'INSERT', 'NO'],
              ]
            : [],
        roles: [
          [user, role, 'YES'],
          [role, nested, 'NO'],
          [user, inactive, 'NO'],
        ],
      }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  const table = panel.getByRole('table')
  await expect(panel.getByRole('button', { name: /reader@%/ })).toContainText('2')
  await expect(table.getByLabel('orders SELECT')).toHaveAttribute('aria-description', '当前数据库')
  await expect(table.getByLabel('orders SELECT')).toBeDisabled()
  await expect(table.getByLabel('可转授权')).toHaveCount(2)
  await expect(table.getByLabel('orders UPDATE')).toHaveAttribute('aria-description', /nested/)
  await expect(table.getByLabel('orders DELETE')).not.toBeChecked()
  await expect(table.getByLabel('summary INSERT')).toBeChecked()
  await expect(table.getByLabel('summary UPDATE')).not.toBeChecked()
  const direct = panel.getByLabel('仅表级', { exact: true })
  await direct.check()
  await expect(panel.getByRole('button', { name: /reader@%/ })).toContainText('1')
  await expect(table.getByLabel('可转授权')).toHaveCount(0)
  await expect(table.getByLabel('orders UPDATE')).not.toBeChecked()
  await table.getByLabel('orders SELECT').uncheck()
  await direct.uncheck()
  await expect(table.getByLabel('orders SELECT')).toBeChecked()
  await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(
    'REVOKE SELECT ON `shop`.`orders` FROM `reader`@`%`;',
  )
  await panel.getByTitle('重置全部变更').click()
  await panel.getByLabel('查看授权的数据库').selectOption('other')
  await expect(table.getByLabel('summary INSERT')).not.toBeChecked()
  await expect(table.getByLabel('orders SELECT')).toBeEnabled()
  await expect(table.getByLabel('orders SELECT')).toBeChecked()
})

test('MySQL 无法读取其他授权来源时保留直接授权并提示范围', async ({ page }) => {
  const row = await workspace(
    page,
    'mysql',
    (r) => {
      if (r.action === 'accounts') return { accounts: [['reader', '%', '正常']], partial: true }
      if (r.action === 'accessMatrix') return [['orders', 'BASE TABLE', "'reader'@'%'", 'SELECT', 'NO']]
      if (r.action === 'accessSources') throw new Error('Access denied')
      return []
    },
    true,
  )
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect(panel).toContainText('当前仅显示表级直接授权')
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await expect(panel.getByLabel('orders SELECT')).toBeDisabled()
})

test('权限矩阵在用户和对象之间切换，同一批编辑可逐行还原并一次应用', async ({ page }) => {
  const reads: string[] = []
  const submitted: string[] = []
  const row = await workspace(page, 'mysql', (r, db) => {
    if (r.action === 'query') submitted.push(r.sql)
    if (r.action === 'accounts')
      return {
        accounts: [
          ['reader', 'localhost', '正常'],
          ['reader', '%', '正常'],
          ['exporter', '%', '已锁定'],
        ],
      }
    if (r.action === 'accessMatrix') {
      reads.push(db)
      return [
        ['orders', 'BASE TABLE', "'reader'@'localhost'", 'SELECT', 'YES'],
        ['orders', 'BASE TABLE', "'reader'@'%'", 'UPDATE', 'NO'],
        ['detail', 'BASE TABLE', null, null, null],
        ['summary', 'VIEW', "'reader'@'localhost'", 'SELECT', 'NO'],
      ]
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  const table = panel.getByRole('table')
  const cell = (label: string) => table.getByRole('checkbox', { name: label, exact: true })
  const preview = panel.getByLabel('变更 SQL', { exact: true })
  await expect(cell('orders SELECT')).toBeChecked()
  await expect(table.getByLabel('可转授权')).toHaveCount(1)
  await expect(cell('orders UPDATE')).not.toBeChecked()
  await expect(cell('summary TRIGGER')).toHaveCount(0)
  await panel.getByLabel('仅看已授权').check()
  await expect(cell('detail SELECT')).toHaveCount(0)
  await panel.getByLabel('筛选对象').fill('ord')
  await expect(cell('summary SELECT')).toHaveCount(0)
  await cell('orders SELECT').uncheck()
  await cell('orders UPDATE').check()
  await cell('orders INSERT').check()
  await expect(panel.getByLabel('查看授权的数据库')).toBeDisabled()
  await table.getByRole('button', { name: 'orders', exact: true }).click()
  await expect(panel.getByRole('button', { name: '按对象' })).toHaveAttribute('aria-pressed', 'true')
  await expect(cell('reader@localhost SELECT')).not.toBeChecked()
  await expect(cell('reader@localhost INSERT')).toBeChecked()
  await expect(cell('reader@% UPDATE')).toBeChecked()
  await cell('exporter@% SELECT').check()
  await expect(preview).toContainText('TO `exporter`@`%`')
  await panel.getByTitle('还原 exporter@%').click()
  await expect(cell('exporter@% SELECT')).not.toBeChecked()
  await cell('reader@% UPDATE').uncheck()
  const sql = [
    'GRANT INSERT, UPDATE ON `shop`.`orders` TO `reader`@`localhost`;',
    'REVOKE SELECT ON `shop`.`orders` FROM `reader`@`localhost`;',
    'REVOKE UPDATE ON `shop`.`orders` FROM `reader`@`%`;',
  ].join('\n')
  expect(await preview.textContent()).toBe(sql)
  await expect(panel.getByLabel('待变更权限')).toContainText('2 个用户 · 1 个对象')
  await panel.getByRole('button', { name: 'SQL 预览' }).click()
  await expect(preview).toBeHidden()
  await table.getByRole('button', { name: 'reader@%', exact: true }).click()
  await expect(cell('orders UPDATE')).not.toBeChecked()
  await panel.getByRole('button', { name: '应用变更' }).click()
  await expect.poll(() => reads).toEqual(['shop', 'shop'])
  expect(submitted).toEqual([sql])
  await expect(page.getByRole('tab')).toHaveCount(1)
  await panel.getByLabel('查看授权的数据库').selectOption('other')
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeDisabled()
  await expect(panel.getByLabel('查看授权的数据库')).toBeEnabled()
  await expect(cell('orders UPDATE')).toBeChecked()
})

test('切换模式忽略迟到的权限结果，切回勾选可还原，关闭前在页内确认', async ({ page }) => {
  let finish: (v: string[][]) => void
  const row = await workspace(page, 'postgres', (r) => {
    if (r.action === 'accounts') return { accounts: [['a"b', '', '可登录']] }
    if (r.action === 'accessMatrix') {
      if (r.schema === 'public') return new Promise<string[][]>((resolve) => (finish = resolve))
      return [['v."x', 'BASE TABLE', 'a"b', 'DELETE', 'NO']]
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect.poll(() => !!finish).toBe(true)
  await panel.getByLabel('选择授权模式').selectOption('archive')
  const cell = panel.getByLabel('v."x DELETE')
  await expect(cell).toBeChecked()
  finish!([['stale', 'BASE TABLE', 'a"b', 'SELECT', 'NO']])
  await cell.uncheck()
  await expect(panel.getByLabel('变更 SQL', { exact: true })).toHaveText(
    'REVOKE DELETE ON TABLE "archive"."v.""x" FROM "a""b";',
  )
  await cell.check()
  await expect(panel.getByLabel('选择授权模式')).toBeEnabled()
  await expect(panel.getByRole('button', { name: '应用变更', exact: true })).toBeDisabled()
  await cell.uncheck()
  await page.getByTitle('关闭标签', { exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(panel.getByRole('alert')).toContainText('放弃')
  await panel.getByText('取消').click()
  await expect(cell).not.toBeChecked()
  await panel.getByTitle('重置全部变更').click()
  await expect(cell).toBeChecked()
  await expect(panel).not.toContainText('stale')
  await cell.uncheck()
  await page.keyboard.press('Meta+w')
  await panel.getByText('丢弃并关闭').click()
  await expect(panel).toHaveCount(0)
})

test('只读权限矩阵仍可双向检索，隐藏所有写入操作', async ({ page }) => {
  const row = await workspace(
    page,
    'postgres',
    (r) => {
      if (r.action === 'accounts') return { accounts: [['audit', '', '不可登录']] }
      if (r.action === 'accessMatrix') return [['invoices', 'BASE TABLE', 'audit', 'SELECT', 'NO']]
      return []
    },
    true,
  )
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect(panel.getByLabel('invoices SELECT')).toBeChecked()
  await expect(panel.getByLabel('invoices SELECT')).toBeDisabled()
  await panel.getByText('按对象').click()
  await expect(panel.getByLabel('audit DELETE')).toBeDisabled()
  await expect(panel.getByText(/重置|应用变更|生成.*SQL|手动指定表|登录状态|新建角色/)).toHaveCount(0)
})
