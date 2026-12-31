import { test, expect } from '@playwright/test'

// Model the Tauri boundary only. These tests never open a database socket
// or call the OS credential store.
for (const kind of ['mysql', 'postgres'] as const) {
  test(kind + ' 的连接、对象树、查询目标和断开流程（模拟桌面命令）', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: () => 1,
          invoke: async (command: string, args: Record<string, any>) => {
            if (command.startsWith('plugin:') || command === 'disconnect') return
            if (command === 'connect') {
              if (args.profile?.tls !== false || args.profile.database !== 'shop')
                throw Error('连接字段异常')
              if (args.test && args.password !== 'dummy') throw Error('密码参数丢失')
              return
            }
            if (command === 'save_secret') {
              if (!args.profile.remember || args.password !== 'dummy') throw Error('凭据保存参数异常')
              return
            }
            if (command !== 'run') throw Error('未识别的桌面命令')
            const r = args.request
            switch (r.action) {
              case 'databases':
                return [['shop'], ['warehouse']]
              case 'schemas':
                return [['public'], ['sales']]
              case 'objects':
                return [
                  ['orders', 'BASE TABLE'],
                  ['summary', 'VIEW'],
                ]
              case 'columns':
                return [{ name: 'id', ty: 'bigint', pk: true }]
              case 'page':
                return {
                  columns: [{ name: 'id', ty: 'bigint', pk: true }],
                  rows: [['9007199254740993']],
                  reason: '',
                  sql: 'SELECT id FROM orders',
                }
              case 'query':
                return {
                  columns: [{ name: 'target', ty: 'text' }],
                  rows: [[args.database + '.' + (r.schema || 'default')]],
                }
              default:
                throw Error('未知操作')
            }
          },
        },
      })
    })
    await page.goto('/')
    await page.locator('.shortcuts').getByText('新建连接').click()
    if (kind === 'postgres') await page.getByText('PostgreSQL', { exact: true }).click()
    await expect(page.locator('.conn .flags')).toContainText('未加密')
    await page.getByPlaceholder('我的数据库').fill(kind + '-dev')
    await page.getByPlaceholder(/连接后选择|默认 postgres/).fill('shop')
    await page.getByPlaceholder('输入密码').fill('dummy')
    await page.getByRole('checkbox').check()
    await page.getByText('测试连接').click()
    await expect(page.locator('.success')).toHaveText('连接成功')
    await page.getByText('保存并连接').click()
    await expect(page.locator('.stat strong')).toHaveText(['1', '1', '1'])
    await page.locator('.quick .entry').click()
    await expect(page.getByLabel('选择数据库')).toHaveValue('shop')
    await page.getByTitle('关闭标签').click()
    const tree = page.locator('.tree')
    if (kind === 'postgres') await tree.getByText('sales', { exact: true }).click()
    await tree.getByText('orders', { exact: true }).click()
    await expect(page.locator('.data tbody')).toContainText('9007199254740993')
    await page.locator('.toolbar').getByText('新建查询').click()
    if (kind === 'postgres') await expect(page.getByLabel('选择模式')).toHaveValue('sales')
    await page.locator('.cm-content').click()
    await page.keyboard.insertText('SELECT 1;')
    await page.keyboard.press('Meta+Enter')
    await expect(page.locator('.results')).toContainText(
      kind === 'postgres' ? 'shop.sales' : 'shop.default',
    )
    await page.getByLabel('选择数据库').selectOption('warehouse')
    if (kind === 'postgres') await expect(page.getByLabel('选择模式')).toHaveValue('')
    await page.getByTitle('运行选中内容或当前语句 (⌘↵)').click()
    await expect(page.locator('.results')).toContainText('warehouse.default')
    await page.locator('.tree-row.root').click({ button: 'right' })
    await page.getByText('断开连接', { exact: true }).click()
    await page.locator('dialog .destructive').click()
    await expect(page.getByRole('region', { name: '工作区概览' })).toBeVisible()
    await expect(page.locator('.tree .online')).not.toBeVisible()
    await expect(page.locator('.stat strong')).toHaveText(['1', '0', '1'])
    await page.locator('.quick .entry').click()
    await expect(page.getByLabel('选择数据库')).toHaveValue('shop')
    expect(await page.pageErrors()).toEqual([])
  })
}

test('连接 URL 仅在明确指定 SSL 时更改 TLS 设置', async ({ page }) => {
  await page.goto('/')
  await page.locator('.shortcuts').getByText('新建连接').click()
  const flags = page.locator('.conn .flags')
  const parse = async (url: string) => {
    await page.getByLabel('连接 URL').fill(url)
    await page.getByText('解析', { exact: true }).click()
  }
  await parse('mysql://reader@db.test/shop')
  await expect(flags).toHaveText('未加密')
  await parse('jdbc:mysql://db.test/shop?useSSL=true')
  await expect(flags).toHaveText('TLS')
  await parse('mysql://reader@db.test/shop')
  await expect(flags).toHaveText('TLS')
  await parse('postgresql://reader@pg.test/shop?sslmode=disable')
  await expect(flags).toHaveText('未加密')
  await parse('postgresql://reader@pg.test/shop?sslmode=verify-full')
  await expect(flags).toHaveText('TLS')
})
