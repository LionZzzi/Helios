import { openWorkspace } from './grid-session'
import { test, expect, type Page } from '@playwright/test'

async function desktop(page: Page) {
  await page.addInitScript(() => {
    const calls: string[] = []
    let abort: ((reason: Error) => void) | undefined
    let lost = false
    Object.assign(window, {
      isTauri: true,
      calls,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        invoke: async (command: string, args: Record<string, any>) => {
          if (command.startsWith('plugin:')) return
          const r = args.request
          calls.push(command === 'run' ? r.action + ':' + args.database : command)
          switch (command) {
            case 'connect':
            case 'reconnect':
              lost = false
              return { version: '18.0', database: args.profile?.database }
            case 'ping':
              if (lost) throw Error('connection lost')
              return
            case 'disconnect':
            case 'save_secret':
              return
            case 'open_sql':
              return { name: 'orders.sql', sql: 'SELECT 77;' }
            case 'save_text':
              return args.name === 'orders.sql' && args.content === 'SELECT 77;'
            case 'cancel_query':
              abort?.(Error('查询已停止'))
              return
            case 'run':
              break
            default:
              throw Error('未识别的命令 ' + command)
          }
          switch (r.action) {
            case 'databases':
              return [['information_schema'], ['analytics'], ['postgres']]
            case 'schemas':
              return [['public'], ['sales']]
            case 'objects':
              return [['orders', 'BASE TABLE']]
            case 'catalog':
              return [['orders', 'customer_id', 'int', '客户编号', '订单']]
            case 'columns':
              return [{ name: 'customer_id', ty: 'int' }]
            case 'query':
              if (r.sql.includes('slow'))
                return new Promise((_, reject) => {
                  abort = reject
                })
              if (r.sql.includes('lost')) {
                lost = true
                throw Error('connection lost')
              }
              return {
                sets: [{ columns: [{ name: 'db', ty: 'text' }], rows: [[args.database]], affected: 0 }],
              }
            case 'page':
              return {
                columns: [{ name: 'id', pk: true, ty: 'int' }],
                rows: [['1']],
                reason: '',
                affected: 0,
              }
            default:
              throw Error('未识别的操作 ' + r.action)
          }
        },
      },
    })
  })
  await page.goto('/')
}
const calls = (page: Page) => page.evaluate(() => (window as any).calls as string[])
async function connect(page: Page, kind = 'postgres') {
  await page.locator('.shortcuts').getByText('新建连接').click()
  if (kind === 'postgres') await page.getByText('PostgreSQL', { exact: true }).click()
  await page.getByPlaceholder('我的数据库').fill('开发')
  await page.getByText('保存并连接').click()
  await page.locator('.root .online').waitFor()
  await page.locator('.quick .entry').click()
}
async function typeSQL(page: Page, sql: string) {
  const cm = page.locator('.cm-content:visible')
  await cm.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText(sql)
}
test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

for (const [kind, target] of [
  ['postgres', 'postgres'],
  ['mysql', 'analytics'],
]) {
  test(kind + ' 空默认库所有新查询入口一致，改名和换色不会断开，重启恢复草稿不执行', async ({ page }) => {
    await desktop(page)
    await connect(page, kind)
    await expect(page.getByLabel('选择数据库')).toHaveValue(target)
    await typeSQL(page, 'SELECT 22;')
    await page.locator('.root').click({ button: 'right' })
    await page.getByText('编辑连接', { exact: true }).click()
    await page.getByPlaceholder('我的数据库').fill('报表')
    await page.locator('.swatches button').nth(4).click()
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await expect(page.locator('.root')).toContainText('报表')
    expect(await calls(page)).not.toContain('disconnect')
    await expect(page.locator('.cm-content')).toContainText('SELECT 22')
    await page.locator('.root').click({ button: 'right' })
    await page.locator('.db-menu').getByText('新建查询').click()
    await expect(page.locator('.query:visible').getByLabel('选择数据库')).toHaveValue(target)
    await typeSQL(page, 'SELECT 33;')
    await page.keyboard.press('Meta+Enter')
    await expect(page.locator('.results')).toContainText(target)
    await page.reload()
    await expect(page.locator('.tab')).toHaveCount(2)
    await expect(page.locator('.query:visible .cm-content')).toContainText('SELECT 33')
    expect(await calls(page)).toEqual([])
    await page.getByTitle('执行历史 (⌘⇧H)').click()
    await expect(page.locator('.hist')).toHaveCount(1)
    await page.locator('.query:visible').getByText('连接', { exact: true }).click()
    await page.locator('dialog .primary').click()
    await expect(page.locator('.root .online')).toBeVisible()
    expect((await calls(page)).filter((c) => c.startsWith('query:'))).toHaveLength(0)
  })
}
test('URL 填表、SSH 和证书、分组、复制、保护、超时均可保存且不保存口令', async ({ page }) => {
  await desktop(page)
  await page.locator('.shortcuts').getByText('新建连接').click()
  await page
    .getByLabel('连接 URL')
    .fill('postgresql://alice:hello%23x@pg.example:7654/bi?currentSchema=sales')
  await page.getByText('解析', { exact: true }).click()
  await expect(page.getByPlaceholder('输入密码')).toHaveValue('hello#x')
  await page.getByLabel('连接分组').fill('研发/订单')
  await page.getByPlaceholder('我的数据库').fill('内部')
  await page.getByText('SSH 隧道', { exact: true }).click()
  await page.getByText('启用 SSH 隧道').click()
  await page.getByLabel('SSH 主机').fill('jump.example')
  await page.getByLabel('SSH 用户名').fill('user')
  await page.getByText('TLS / SSL', { exact: true }).click()
  const tls = page.getByRole('combobox', { name: 'TLS', exact: true })
  await expect(tls).toHaveValue('false')
  await tls.selectOption('true')
  await page.getByLabel('CA 证书', { exact: true }).fill('/tmp/ca.pem')
  await page.getByText('高级', { exact: true }).click()
  await page.getByLabel('查询超时').fill('42')
  await page.getByText('安全', { exact: true }).click()
  await page.getByText('只读连接', { exact: true }).click()
  await page.getByText('生产环境保护 · 全部数据库').click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.locator('.group')).toHaveCount(2)
  await page.locator('.root').click({ button: 'right' })
  await page.getByText('复制连接', { exact: true }).click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.locator('.root')).toHaveCount(2)
  await page.locator('.root').last().click({ button: 'right' })
  await page.getByText('置顶', { exact: true }).click()
  await expect(page.locator('.root').first()).toContainText('副本')
  const data = await page.evaluate(() => JSON.parse(localStorage.getItem('helios.profiles')!))
  expect(JSON.stringify(data)).not.toContain('hello')
  expect(data[0]).toMatchObject({
    kind: 'postgres',
    database: 'bi',
    schema: 'sales',
    port: 7654,
    readOnly: true,
    production: true,
    ssh: { host: 'jump.example' },
    queryTimeout: 42,
    tls: true,
    ca: '/tmp/ca.pem',
  })
  expect(data[1].id).not.toBe(data[0].id)
})
test('DBX 直连导入保留安全范围和 PG 模式，前端阻止写入', async ({ page }) => {
  await desktop(page)
  await page.locator('.home').getByText('导入连接').click()
  await page.locator('dialog input[type=file]').setInputFiles({
    name: 'dbx.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        connections: [
          {
            host: 'db.test',
            username: 'u',
            db_type: 'postgres',
            database: 'analytics',
            default_schema: 'sales',
            read_only: true,
            production_databases: ['analytics'],
          },
        ],
      }),
    ),
  })
  await page.getByText('导入所选 (1)').click()
  await page.locator('.quick .entry').click()
  await page.locator('dialog .primary').click()
  await expect(page.getByLabel('选择模式')).toHaveValue('sales')
  await expect(page.locator('.query.production')).toBeVisible()
  await typeSQL(page, 'DELETE FROM orders')
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByRole('status')).toContainText('只读')
  expect(await calls(page)).not.toContain('query:analytics')
  await page.locator('.tree').getByText('orders', { exact: true }).click()
  await expect(page.locator('.grid-actions')).toContainText('只读')
  await expect(page.locator('.grid-actions .commit')).toHaveCount(0)
})
test('元数据补全与别名、停止执行、掉线恢复，写入不会重发', async ({ page }) => {
  await desktop(page)
  await connect(page)
  await typeSQL(page, 'SELECT  FROM orders o')
  await page.keyboard.press('Meta+ArrowLeft')
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.type('o.')
  await page.keyboard.press('Control+Space')
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('customer_id')
  await page.keyboard.press('Escape')
  await typeSQL(page, "SELECT 'slow'")
  await page.keyboard.press('Meta+Enter')
  await page.getByTitle('停止执行').click()
  await expect(page.locator('.query-error')).toContainText('查询已停止')
  await typeSQL(page, "UPDATE orders SET val='lost'")
  await page.keyboard.press('Meta+Enter')
  await page.getByText('确认执行', { exact: true }).click()
  await expect.poll(() => calls(page)).toContain('reconnect')
  expect((await calls(page)).filter((v) => v.startsWith('query:'))).toHaveLength(2)
  await expect(page.locator('.cm-content')).toContainText('lost')
})
test('多结果、执行计划、手动事务回滚及提交、表 DDL', async ({ page }) => {
  await openWorkspace(page)
  await typeSQL(page, 'SELECT 11; SELECT 22;')
  await page.getByTitle('执行全部 SQL').click()
  await page.getByText('确认执行', { exact: true }).click()
  await expect(page.locator('.results')).toContainText('11')
  await page.locator('.result-tabs button').nth(1).click()
  await expect(page.locator('.results')).toContainText('22')
  await page.getByTitle('执行摘要').click()
  await expect(page.locator('.summary tbody tr')).toHaveCount(2)
  await typeSQL(page, 'SELECT * FROM codes')
  await page.getByTitle('查看执行计划').click()
  await expect(page.locator('.plan')).toContainText(/SCAN/i)
  for (const action of ['回滚', '提交']) {
    await page.getByTitle('开启手动事务').click()
    await expect(page.getByTitle('提交事务')).toBeEnabled()
    await typeSQL(page, "UPDATE codes SET name='手动事务' WHERE id=1")
    await page.keyboard.press('Meta+Enter')
    await page.getByText('确认执行', { exact: true }).click()
    await expect(page.locator('.grid-view:visible')).toContainText('1 行受影响')
    await page.getByTitle(action + '事务').click()
    await page.locator('dialog .destructive').click()
    await expect(page.getByTitle('开启手动事务')).toBeEnabled()
    await typeSQL(page, 'SELECT name FROM codes WHERE id=1')
    await page.keyboard.press('Meta+Enter')
    await expect(page.locator('.results:visible tbody')).toContainText(action === '回滚' ? 'A' : '手动事务')
  }
  await page.locator('.tree').getByText('codes', { exact: true }).click({ button: 'right' })
  await page.getByText('查看 DDL', { exact: true }).click()
  const ddl = page.locator('#reference').getByRole('complementary', { name: '查看 DDL' })
  await expect(ddl.getByLabel('DDL 内容')).toContainText('CREATE TABLE codes')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.results:visible tbody')).toContainText('手动事务')
  await page.getByTitle('SQL 库 (⌘⇧L)').click()
  await expect(ddl).toBeHidden()
  await expect(page.getByRole('complementary', { name: 'SQL 库' })).toBeVisible()
})
test('打开 SQL 文件不自动执行，另存和执行全部', async ({ page }) => {
  await desktop(page)
  await connect(page)
  await page.keyboard.press('Meta+o')
  await expect(page.locator('.query:visible .cm-content')).toContainText('SELECT 77')
  expect(await calls(page)).not.toContain('query:postgres')
  await page.locator('.query:visible').getByTitle('另存为 SQL 文件').click()
  await expect(page.getByRole('status')).toContainText('SQL 文件已保存')
  await page.locator('.query:visible').getByTitle('执行全部 SQL').click()
  await expect(page.locator('.results:visible')).toContainText('postgres')
})

test('恢复表标签不自动读库，重连后重新获取数据', async ({ page }) => {
  await desktop(page)
  await connect(page, 'mysql')
  await page.locator('.tree').getByText('orders', { exact: true }).click()
  await expect(page.locator('.data:visible')).toContainText('1')
  await page.reload()
  await expect(page.locator('.grid-view:visible')).toContainText('连接后重新加载数据')
  expect(await calls(page)).toEqual([])
  await page.locator('.grid-view:visible .link').click()
  await page.locator('dialog .primary').click()
  await expect(page.locator('.data:visible')).toContainText('1')
  expect(await calls(page)).toContain('page:analytics')
})
test('生产水印及确认不能被普通写入流程跳过，空闲后保留 SQL', async ({ page }) => {
  await desktop(page)
  await page.locator('.shortcuts').getByText('新建连接').click()
  await page.getByPlaceholder('我的数据库').fill('交易')
  await page.locator('.sections').getByText('安全').click()
  await page.getByText('生产环境保护 · 全部数据库').click()
  await page.locator('.sections').getByText('高级').click()
  await page.getByLabel('空闲断开').fill('3')
  await page.getByText('保存并连接').click()
  await page.locator('.root .online').waitFor()
  await page.locator('.quick .entry').click()
  await expect(page.locator('.query.production')).toHaveAttribute('data-env', /交易/)
  await typeSQL(page, 'UPDATE t SET v=1')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('dialog')).toContainText('确认生产环境操作')
  await page.locator('dialog').getByText('取消', { exact: true }).click()
  expect(await calls(page)).not.toContain('query:analytics')
  await expect(page.locator('.root .online')).toHaveCount(0, { timeout: 7000 })
  await expect(page.locator('.cm-content')).toContainText('UPDATE t')
  expect(await calls(page)).toContain('disconnect')
})
test('新建分组时回车选词不会提前保存，Esc 取消后不留下空文件夹', async ({ page }) => {
  await page.goto('/')
  await page.getByTitle('新建分组').click()
  const tree = page.locator('.tree')
  const input = tree.getByLabel('分组名称')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tree.getByText('暂无连接')).toBeHidden()
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(tree.getByText('暂无连接')).toBeVisible()
  await expect(tree.locator('.group')).toHaveCount(0)
})
test('新建分组时定位到树内的文件夹，失焦保存并展开子分组所在路径', async ({ page }) => {
  await page.addInitScript(() => {
    const groups = Array.from({ length: 50 }, (_, i) => '项目' + i)
    localStorage.setItem('helios.groups', JSON.stringify([...groups, '新建分组']))
    localStorage.setItem('helios.folded', JSON.stringify(['项目0']))
  })
  await page.goto('/')
  const search = page.getByLabel('搜索连接与对象')
  await search.fill('找不到的连接')
  await page.getByTitle('仅显示已连接').click()
  await page.getByTitle('新建分组').click()
  const input = page.locator('.tree-row.group').getByLabel('分组名称')
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport({ ratio: 1 })
  await expect(input).toHaveValue('新建分组 2')
  await page.keyboard.insertText('项目0 / 测试库')
  await search.click()
  const names = page.locator('.tree-row.group .name')
  await expect(names.nth(1)).toHaveText('测试库')
  await expect(names.first()).toBeInViewport({ ratio: 1 })
  await expect(names.nth(1)).toBeInViewport({ ratio: 1 })
  await expect(search).toBeFocused()
})
test('展开折叠的长分组后，新文件夹仍在视野内', async ({ page }) => {
  await page.addInitScript(() => {
    const groups = Array.from({ length: 40 }, (_, i) => '开发/项目' + i)
    localStorage.setItem('helios.groups', JSON.stringify(groups))
    localStorage.setItem('helios.folded', JSON.stringify(['开发']))
  })
  await page.goto('/')
  await page.getByTitle('新建分组').click()
  await page.keyboard.insertText('开发/报表')
  await page.keyboard.press('Enter')
  const tree = page.locator('.tree')
  await expect(tree.locator('.fold-enter-active')).toHaveCount(0)
  await expect(tree.getByText('报表', { exact: true })).toBeInViewport({ ratio: 1 })
})
function groupRow(page: Page, path: string) {
  return page.locator(`.tree-row.group[data-group="${path}"]`)
}
async function addGroup(page: Page, path: string) {
  await page.getByTitle('新建分组').click()
  await page.keyboard.insertText(path)
  await page.keyboard.press('Enter')
  await expect(groupRow(page, path)).toBeVisible()
}
test('在折叠分组下就地命名子组，还能继续创建下一级', async ({ page }) => {
  await page.goto('/')
  await addGroup(page, '研发/新建分组')
  const tree = page.locator('.tree')
  const parent = groupRow(page, '研发')
  await parent.click()
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await parent.getByTitle('新建子分组').click()
  const input = tree.getByLabel('分组名称')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('新建分组 2')
  await expect(parent).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.insertText('服务')
  await page.keyboard.press('Enter')
  await groupRow(page, '研发/服务').getByTitle('新建子分组').click()
  await expect(input).toHaveValue('新建分组')
  await page.keyboard.insertText('订单')
  await page.keyboard.press('Enter')
  await page.reload()
  await expect(groupRow(page, '研发/服务/订单')).toBeVisible()
  await parent.click()
  await expect(tree.getByText('订单')).toBeHidden()
})
test('连接拖入子组后，拖动整个分组会保留子组、连接和折叠状态', async ({ page }) => {
  await desktop(page)
  await addGroup(page, '研发/平台/报表')
  await addGroup(page, '归档')
  await page.locator('.shortcuts').getByText('新建连接').click()
  await page.getByPlaceholder('我的数据库').fill('分析库')
  await page.locator('dialog').getByText('保存', { exact: true }).click()
  const connection = page.locator('.tree-row.root')
  await connection.dragTo(groupRow(page, '研发/平台/报表'))
  await expect(groupRow(page, '研发/平台/报表')).toContainText('1')
  const source = groupRow(page, '研发/平台')
  const target = groupRow(page, '归档')
  await source.click()
  await expect(connection).toBeHidden()
  await target.click()
  await source.dragTo(target)
  const moved = groupRow(page, '归档/平台')
  await expect(moved).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.tree-row.group .name')).toHaveText(['研发', '归档', '平台'])
  await expect(source).toHaveCount(0)
  await page.reload()
  await expect(moved).toHaveAttribute('aria-expanded', 'false')
  await moved.click()
  await expect(groupRow(page, '归档/平台/报表')).toContainText('1')
  await expect(connection).toContainText('分析库')
})
test('分组不能拖到自身下级或覆盖同名组，拖到树的空白处可移回顶层', async ({ page }) => {
  await page.goto('/')
  await addGroup(page, '研发/报表/每日')
  await addGroup(page, '归档/报表')
  const source = groupRow(page, '研发/报表')
  await source.dragTo(groupRow(page, '研发/报表/每日'))
  await expect(source).toBeVisible()
  await source.dragTo(groupRow(page, '归档'))
  await expect(page.getByRole('status')).toContainText('同名分组')
  await expect(source).toBeVisible()
  const tree = page.locator('.tree')
  await source.dragTo(tree, { targetPosition: { x: 60, y: 300 } })
  await expect(groupRow(page, '报表/每日')).toBeVisible()
  await page.reload()
  await expect(source).toHaveCount(0)
  await expect(groupRow(page, '报表/每日')).toBeVisible()
  await expect(groupRow(page, '归档/报表')).toBeVisible()
})
test('拖动跨组并持久化，导出当前数据和查看单元格详情', async ({ page }) => {
  await desktop(page)
  await page.locator('.shortcuts').getByText('新建连接').click()
  await page.getByPlaceholder('我的数据库').fill('源配置')
  await page.locator('dialog').getByText('保存', { exact: true }).click()
  await page.getByTitle('新建分组').click()
  const group = page.locator('.tree-row.group')
  await expect(group.getByLabel('分组名称')).toBeFocused()
  await page.keyboard.insertText('目标组')
  await page.keyboard.press('Enter')
  await expect(group.getByText('目标组', { exact: true })).toBeVisible()
  const root = page.locator('.tree-row.root')
  await root.dragTo(group)
  await expect(group).toContainText('1')
  await page.reload()
  await expect(group).toContainText('1')
  await page.locator('.quick .entry').click()
  await page.locator('dialog .primary').click()
  await typeSQL(page, 'SELECT 1')
  await page.keyboard.press('Meta+Enter')
  await page.locator('.results:visible tbody td').nth(1).click({ button: 'right' })
  await page.getByText('单元格详情', { exact: true }).click()
  await expect(page.locator('dialog pre')).not.toBeEmpty()
  await page.locator('dialog .primary').click()
  await page.locator('.query:visible').getByTitle('导出结果').click()
  await page.locator('dialog').getByText('JSON').click()
  await page.locator('dialog .primary').click()
  await expect.poll(() => calls(page)).toContain('save_text')
})
