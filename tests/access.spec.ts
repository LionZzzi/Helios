import { test, expect } from '@playwright/test'
import { workspace } from './tree-session'

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

for (const kind of ['mysql', 'postgres'] as const)
  test(kind + ' 用户与权限使用独立标签页，切回时保留筛选和授权草稿', async ({ page }) => {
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
      if (r.action === 'accessMatrix') return [['order `"s', 'BASE TABLE', null, null, null]]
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
    await panel.getByRole('button', { name: '生成变更 SQL' }).click()
    const editor = page.locator('.cm-content')
    await expect(editor).toContainText(
      kind === 'mysql'
        ? 'GRANT SELECT ON `shop`.`order ``"s` TO `reader`@`localhost`'
        : 'GRANT SELECT ON TABLE "public"."order `""s" TO "reader"',
    )
    await expect(panel).toBeHidden()
    await page.locator('.tree .root').click({ button: 'right' })
    await page.locator('.db-menu').getByText('用户与权限').click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByLabel('搜索用户')).toHaveValue('read')
    await expect(panel.getByLabel('order `"s SELECT')).toBeChecked()
    await expect(panel.getByLabel('变更 SQL')).toContainText('reader')
    await row('用户与权限').click()
    await expect(page.getByRole('tab')).toHaveCount(2)
    await tab.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: '标签页操作' })
    await expect(menu.getByText('复制 SQL')).toHaveCount(0)
    await expect(menu.getByText('重命名标签页')).toHaveCount(0)
    await menu.getByText('关闭标签页', { exact: true }).click()
    await expect(tab).toHaveCount(0)
    await expect(editor).toBeVisible()
    expect(executed).toEqual([])
  })

test('PostgreSQL 角色按对象合并授权，切库后忽略旧响应，撤销 SQL 使用当前库和模式', async ({ page }) => {
  let finish: (rows: string[][]) => void
  const row = await workspace(page, 'postgres', (r, db) => {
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
  await panel.getByText('生成 SQL', { exact: true }).click()
  await expect(page.locator('.cm-content')).toContainText(
    'REVOKE UPDATE ON TABLE "archive"."orders" FROM "audit";',
  )
  await expect(page.getByLabel('选择数据库')).toHaveValue('other')
  await expect(page.getByLabel('选择模式')).toHaveValue('archive')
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
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts')
      return {
        accounts: [
          ['reader', 'localhost', '正常'],
          ['reader', '%', '已锁定'],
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
  await panel.getByText('生成 SQL', { exact: true }).click()
  await expect(page.locator('.cm-content')).toContainText('ALTER USER `reader`@`%` ACCOUNT UNLOCK;')
  await page.getByRole('tab', { name: /用户与权限/ }).click()
  await panel.getByRole('button', { name: '新建用户' }).click()
  await panel.getByLabel('新账号名称').fill('new`user')
  await expect(panel.getByLabel('新账号 SQL')).toHaveText(
    'CREATE USER `new``user`@`localhost` ACCOUNT LOCK;',
  )
  await panel.getByText('生成 SQL', { exact: true }).click()
  await expect(page.locator('.query:visible .cm-content')).toContainText(
    'CREATE USER `new``user`@`localhost` ACCOUNT LOCK;',
  )
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('权限页生成的 SQL 确认执行成功后才刷新授权', async ({ page }) => {
  let executed = false
  let reads = 0
  const row = await workspace(page, 'mysql', (r) => {
    if (r.action === 'accounts') return { accounts: [['reader', '%', '正常']] }
    if (r.action === 'accessMatrix') {
      reads++
      return [['orders', 'BASE TABLE', executed ? "'reader'@'%'" : null, executed ? 'SELECT' : null, 'NO']]
    }
    if (r.action === 'query') {
      executed = true
      return { sets: [] }
    }
    return []
  })
  await row('用户与权限').click()
  const panel = page.getByRole('region', { name: '用户与权限' })
  await expect(panel.getByLabel('orders SELECT')).not.toBeChecked()
  await panel.getByLabel('orders SELECT').check()
  await panel.getByText('生成变更 SQL').click()
  await page.locator('.cm-content').click()
  await page.keyboard.press('Meta+Enter')
  const confirm = page.getByRole('dialog')
  await expect(confirm).toContainText('GRANT SELECT')
  expect(executed).toBe(false)
  expect(reads).toBe(1)
  await confirm.getByRole('button', { name: '确认执行' }).click()
  await page.getByRole('tab', { name: /用户与权限/ }).click()
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await expect(panel.getByText('生成变更 SQL')).toBeDisabled()
  expect(reads).toBe(2)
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
  await expect(panel.getByText('生成变更 SQL')).toBeInViewport({ ratio: 1 })
  await page.reload()
  await expect(panel).toContainText('连接已断开')
  expect(await page.evaluate(() => localStorage.getItem('helios.workspace'))).not.toContain('beta')
  await panel.getByText('重新连接').click()
  await expect(panel.getByLabel('orders SELECT')).toBeChecked()
  await page.locator('.tree .root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('断开连接').click()
  await expect(page.getByRole('tab', { name: /用户与权限/ })).toHaveCount(0)
})

test('权限矩阵在用户和对象之间切换，同一批编辑可逐行还原并合并到 SQL', async ({ page }) => {
  const reads: string[] = []
  const row = await workspace(page, 'mysql', (r, db) => {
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
  await panel.getByRole('button', { name: '生成变更 SQL' }).click()
  await expect(page.locator('.cm-content .cm-line')).toHaveText(sql.split('\n'))
  expect(reads).toEqual(['shop'])
  await page.getByRole('tab', { name: /用户与权限/ }).click()
  await panel.getByLabel('查看授权的数据库').selectOption('other')
  await expect(panel.getByText('生成变更 SQL')).toBeDisabled()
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
  await expect(panel.getByText('生成变更 SQL')).toBeDisabled()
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
  await expect(panel.getByText(/重置|生成.*SQL|手动指定表|登录状态|新建角色/)).toHaveCount(0)
})
