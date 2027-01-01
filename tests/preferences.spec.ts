import { test, expect, type Page } from '@playwright/test'
import { openWorkspace } from './grid-session'
import { connectTestSession } from './session'

const settings = (page: Page) => page.getByRole('region', { name: '全局设置' })
async function openSettings(page: Page) {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  return settings(page)
}

test('离线打开唯一设置标签，草稿切页保留，关闭确认，应用后恢复外观', async ({ page }) => {
  await page.goto('/')
  await page.keyboard.press('Meta+,')
  const view = settings(page)
  await expect(view).toBeVisible()
  await view.getByRole('button', { name: '深色', exact: true }).click()
  await page.keyboard.press('Meta+t')
  await expect(page.getByLabel('SQL 编辑器')).toBeVisible()
  await openSettings(page)
  await expect(page.getByRole('tab', { name: /全局设置/ })).toHaveCount(1)
  await expect(view.getByRole('button', { name: '深色', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.keyboard.press('Meta+w')
  await expect(page.getByRole('dialog')).toContainText('尚未应用的设置')
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await view.getByRole('button', { name: '应用', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('tab', { name: /全局设置/ })).toHaveCount(0)
  await expect(page.getByLabel('SQL 编辑器')).toBeVisible()
})

test('搜索设置定位 SQL 编辑器，应用保留原查询和撤销记录，新页使用新参数规则', async ({ page }) => {
  await page.goto('/')
  await page.keyboard.press('Meta+t')
  const editor = page.getByLabel('SQL 编辑器', { exact: true })
  await editor.click()
  await page.keyboard.insertText('select id from t')
  const view = await openSettings(page)
  const search = view.getByRole('searchbox')
  await search.fill('行号')
  await search.press('Enter')
  await view.getByRole('switch', { name: '显示行号' }).uncheck()
  await view.getByLabel('关键字大小写').selectOption('lower')
  await view.getByRole('switch', { name: '大括号参数' }).check()
  await view.getByRole('button', { name: '应用并关闭' }).click()
  await expect(editor).toHaveText('select id from t')
  await expect(page.locator('.cm-lineNumbers')).toHaveCount(0)
  await page.getByTitle('格式化 SQL', { exact: true }).click()
  await expect(editor).toHaveText(/select.*from/s)
  await expect(editor.locator('.cm-line')).not.toHaveCount(1)
  await editor.click()
  await page.keyboard.press('Meta+z')
  await expect(editor).toHaveText('select id from t')
  await page.getByTitle('SQL 参数设置').click()
  await expect(page.getByLabel(/大括号命名参数/)).not.toBeChecked()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+t')
  await page.getByTitle('SQL 参数设置').last().click()
  await expect(page.getByLabel(/大括号命名参数/)).toBeChecked()
})

test('数据与结果区分单表覆盖与全局默认，不重载打开的表', async ({ page }) => {
  await openWorkspace(page)
  await page.getByTitle('SQL 库 (⌘⇧L)', { exact: true }).click()
  const view = await openSettings(page)
  await view.getByRole('button', { name: '数据与结果', exact: true }).click({ timeout: 3000 })
  await view.getByLabel('打开表时每页行数').selectOption('25')
  await view.getByLabel('查询结果每批行数').selectOption('200')
  await view.getByRole('button', { name: '应用并关闭' }).click()
  const table = page.getByRole('tab', { name: /records@main/ })
  await table.click()
  const size = page.getByLabel('每页行数', { exact: true })
  await expect(size).toHaveValue('100')
  await size.selectOption('50')
  await page.getByTitle('表格分页设置').click()
  await page.getByRole('button', { name: '设为此表的默认值' }).click()
  async function reopen() {
    await table.getByTitle('关闭标签').click()
    await page.locator('.tree-row').getByText('records', { exact: true }).click()
  }
  await reopen()
  await expect(page.locator('.data:visible tbody tr')).toHaveCount(50)
  await page.getByTitle('表格分页设置').click()
  await page.getByRole('button', { name: '使用全局默认值' }).click()
  await reopen()
  await expect(page.locator('.data:visible tbody tr')).toHaveCount(25)
})

test('连接超时继承和覆盖传到测试连接，恢复继承不改变原连接保护', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        invoke: async (
          command: string,
          args: { profile: { queryTimeout: number; readOnly: boolean; production: boolean } },
        ) => {
          if (command.startsWith('plugin:')) return
          if (command === 'connect') {
            const p = args.profile
            return { version: [p.queryTimeout, p.readOnly, p.production].join('/'), database: 'main' }
          }
          throw Error(command)
        },
      },
    })
  })
  await page.goto('/')
  const view = await openSettings(page)
  await view.getByRole('button', { name: '连接', exact: true }).click({ timeout: 3000 })
  const timeout = view.getByLabel('查询超时', { exact: true })
  await timeout.fill('0')
  await expect(view.getByRole('button', { name: '应用', exact: true })).toBeDisabled()
  await timeout.fill('180')
  await view.getByText('应用并关闭').click()
  await page.getByRole('banner').getByText('新建连接').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '安全', exact: true }).click()
  await dialog.getByText('只读连接', { exact: true }).click()
  await dialog.getByText('生产环境保护 · 全部数据库').click()
  await dialog.getByText('高级', { exact: true }).click()
  const input = dialog.getByLabel('查询超时', { exact: true })
  await expect(input).toHaveValue('180')
  await input.fill('42')
  await dialog.getByText('测试连接').click()
  await expect(dialog).toContainText('42/true/true')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  const v = await openSettings(page)
  await v.getByRole('button', { name: '连接', exact: true }).click()
  await v.getByLabel('查询超时', { exact: true }).fill('240')
  await v.getByText('应用并关闭').click()
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.getByText('编辑连接', { exact: true }).click()
  await dialog.getByText('高级', { exact: true }).click()
  await expect(input).toHaveValue('42')
  await dialog.getByTitle('查询超时恢复继承').click()
  await dialog.getByText('测试连接').click()
  await expect(dialog).toContainText('240/true/true')
  await expect(input).toHaveValue('240')
})

test('历史与恢复取消清理保留 SQL 草稿，确认应用后只清除本机快照', async ({ page }) => {
  await page.goto('/')
  await page.keyboard.press('Meta+t')
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText('SELECT 19')
  const v = await openSettings(page)
  await v.getByRole('button', { name: '历史与恢复', exact: true }).click({ timeout: 3000 })
  await v.getByRole('switch', { name: '重启时恢复标签和 SQL 草稿' }).uncheck()
  await v.getByText('应用并关闭').click()
  const confirm = page.getByRole('dialog')
  await confirm.getByText('取消', { exact: true }).click()
  await page.reload()
  await expect(page.getByLabel('SQL 编辑器')).toHaveText('SELECT 19')
  await openSettings(page)
  await v.getByRole('button', { name: '历史与恢复', exact: true }).click()
  await v.getByRole('switch', { name: '重启时恢复标签和 SQL 草稿' }).uncheck()
  await v.getByText('应用并关闭').click()
  await confirm.getByText('移除并应用').click()
  await expect(page.getByLabel('SQL 编辑器')).toHaveText('SELECT 19')
  await page.reload()
  await expect(page.getByRole('tab')).toHaveCount(0)
})

test('安全预览可取消且不改变只读执行方式，关闭额外提示后仍拦截写入', async ({ page }) => {
  const seen: boolean[] = []
  await connectTestSession(page, (r) => {
    if (r.action !== 'query') return []
    seen.push(r.confirmed)
    return { columns: [{ name: 'id', ty: 'int' }], rows: [['5']], affected: 0 }
  })
  const v = await openSettings(page)
  await v.getByRole('button', { name: '安全', exact: true }).click({ timeout: 3000 })
  await v.getByRole('switch', { name: '执行前预览只读 SQL' }).check()
  await v.getByText('应用并关闭').click()
  await page.keyboard.press('Meta+t')
  const editor = page.getByLabel('SQL 编辑器', { exact: true })
  await editor.click()
  await page.keyboard.insertText('SELECT 5')
  await page.keyboard.press('Meta+Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('SELECT 5')
  await dialog.getByText('取消', { exact: true }).click()
  expect(seen).toEqual([])
  await editor.click()
  await page.keyboard.press('Meta+Enter')
  await dialog.getByText('继续执行', { exact: true }).click()
  await expect.poll(() => seen).toEqual([false])
  await openSettings(page)
  await v.getByRole('button', { name: '安全', exact: true }).click()
  await v.getByText('恢复本页默认').click()
  await v.getByText('应用并关闭').click()
  await editor.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('DELETE FROM orders')
  await page.keyboard.press('Meta+Enter')
  await expect(dialog).toContainText('确认执行 SQL')
  await page.keyboard.press('Escape')
  expect(seen).toEqual([false])
})

test('快捷键冲突阻止应用，重绑后新旧按键与入口提示同步', async ({ page }) => {
  await page.goto('/')
  const v = await openSettings(page)
  await v.getByRole('button', { name: '快捷键', exact: true }).click({ timeout: 3000 })
  const binding = v.getByLabel('新建查询快捷键')
  await binding.press('Meta+n')
  await expect(v.getByText(/与「新建连接」冲突/)).toBeVisible()
  await expect(v.getByText('应用', { exact: true })).toBeDisabled()
  await binding.press('Meta+Shift+t')
  await v.getByText('应用并关闭').click()
  await page.reload()
  await expect(page.getByRole('banner').getByTitle('新建查询 (⌘⇧T)')).toBeVisible()
  await page.keyboard.press('Meta+t')
  await expect(page.getByRole('tab')).toHaveCount(0)
  await page.keyboard.press('Meta+Shift+t')
  await expect(page.getByRole('tab', { name: /查询 1/ })).toBeVisible()
})

test('批次快捷修改与未应用的设置冲突时可选择当前值，仅本次不影响重跑', async ({ page }) => {
  const sizes: number[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'query') {
      sizes.push(r.batchSize!)
      return {
        sets: [
          {
            columns: [{ name: 'id', ty: 'int' }],
            rows: [['1']],
            affected: 0,
            loadedRows: 1,
            hasMore: true,
            resultId: r.task,
          },
        ],
      }
    }
    if (r.action === 'fetchNext') {
      sizes.push(r.size)
      return { loadedRows: 1, hasMore: false }
    }
    return []
  })
  await page.keyboard.press('Meta+t')
  const editor = page.getByLabel('SQL 编辑器', { exact: true })
  await editor.click()
  await page.keyboard.insertText('SELECT 1')
  await page.keyboard.press('Meta+Enter')
  const batch = page.getByLabel('每批行数', { exact: true })
  await expect(batch).toHaveValue('500')
  const v = await openSettings(page)
  await v.getByRole('searchbox').fill('行数')
  await v.getByRole('searchbox').press('ArrowDown')
  await v.getByRole('searchbox').press('Enter')
  const draft = v.getByLabel('查询结果每批行数')
  await expect(draft).toBeFocused({ timeout: 2000 })
  await draft.selectOption('1000')
  await page.getByRole('tab', { name: /查询 1/ }).click()
  await batch.selectOption('200')
  await page.getByTitle('查询批次设置').click()
  await page.getByText('修改全局设置').click()
  await expect(v.getByText('应用', { exact: true })).toBeDisabled()
  await v.getByText('使用新值', { exact: true }).click()
  await expect(draft).toHaveValue('200')
  await v.getByText('关闭', { exact: true }).click()
  await page.getByTitle('查询批次设置').click()
  await page.getByLabel('目标批次大小').selectOption('100')
  await page.getByText('仅本次', { exact: true }).click()
  await page.getByRole('button', { name: '获取下一批', exact: true }).click()
  await expect.poll(() => sizes).toEqual([500, 100])
  await editor.click()
  await page.keyboard.press('Meta+Enter')
  await expect.poll(() => sizes).toEqual([500, 100, 200])
  await expect(batch).toHaveValue('200')
})

test('从连接表单修改全局超时，未保存的连接信息与单独值都保留', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('banner').getByText('新建连接').click()
  await page.getByPlaceholder('我的数据库').fill('分析测试库')
  await page.getByText('高级', { exact: true }).click()
  await page.getByLabel('连接超时', { exact: true }).fill('21')
  await page.getByRole('button', { name: '修改全局超时' }).click({ timeout: 3000 })
  const global = page.getByRole('dialog', { name: '全局设置 · 连接' })
  await global.getByLabel('连接超时', { exact: true }).fill('45')
  await global.getByLabel('查询超时', { exact: true }).fill('215')
  await global.getByText('应用并返回', { exact: true }).click()
  await expect(page.getByLabel('连接超时', { exact: true })).toHaveValue('21')
  await expect(page.getByLabel('查询超时', { exact: true })).toHaveValue('215')
  await page.getByText('常规', { exact: true }).click()
  await expect(page.getByPlaceholder('我的数据库')).toHaveValue('分析测试库')
  await page.getByText('取消', { exact: true }).click()
  const view = await openSettings(page)
  await view.getByRole('button', { name: '连接', exact: true }).click()
  await expect(view.getByLabel('连接超时', { exact: true })).toHaveValue('45')
})

test('编辑器内按自定义全局快捷键不误改 SQL，关闭后回到原查询', async ({ page }) => {
  await page.goto('/')
  await page.keyboard.press('Meta+t')
  const editor = page.locator('.cm-content:visible')
  await editor.click()
  await page.keyboard.insertText('SELECT 22')
  await page.keyboard.press('Meta+t')
  await page.getByRole('tab', { name: /查询 1/ }).click()
  const view = await openSettings(page)
  await view.getByRole('button', { name: '快捷键', exact: true }).click()
  await view.getByLabel('全局设置快捷键').press('Meta+d')
  await view.getByText('应用并关闭').click()
  await expect(editor).toHaveText('SELECT 22')
  await editor.click()
  await page.keyboard.press('Meta+d')
  await expect(view).toBeVisible()
  await view.getByText('关闭', { exact: true }).click()
  await expect(editor).toHaveText('SELECT 22')
})

test('跟随系统时解除桌面主题锁定并响应系统外观变化', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        invoke: async (command: string, args: { value: string | null }) => {
          if (command === 'plugin:window|set_theme')
            document.documentElement.dataset.nativeTheme = String(args.value)
        },
      },
    })
  })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-native-theme', 'light')
  const view = await openSettings(page)
  await view.getByRole('button', { name: '跟随系统', exact: true }).click()
  await view.getByText('应用并关闭').click()
  await expect(page.locator('html')).toHaveAttribute('data-native-theme', 'null', { timeout: 2000 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.locator('html')).toHaveAttribute('data-native-theme', 'null')
})
