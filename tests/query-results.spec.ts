import { expect, test, type Page } from '@playwright/test'
import type { Request } from '../src/types'
import { connectTestSession } from './session'

function rows(offset: number, size: number) {
  return Array.from({ length: size }, (_, i) => [String(offset + i + 1), '客户 ' + (offset + i + 1)])
}

async function setup(page: Page, total: number, override?: (r: Request) => unknown) {
  const calls: Request[] = []
  const ipc: { command: string; args: Record<string, unknown> }[] = []
  await connectTestSession(page, (r) => {
    calls.push(r)
    const value = override?.(r)
    if (value !== undefined) return value
    switch (r.action) {
      case 'query': {
        const loadedRows = Math.min(total, r.batchSize!)
        return {
          sets: [
            {
              columns: total
                ? [
                    { name: 'id', ty: 'int' },
                    { name: 'name', ty: 'varchar' },
                  ]
                : [],
              rows: rows(0, loadedRows),
              loadedRows,
              hasMore: loadedRows < total,
              resultId: loadedRows < total ? r.task : undefined,
              canCount: true,
              truncated: loadedRows < total,
            },
          ],
        }
      }
      case 'fetchNext': {
        const loadedRows = Math.min(total, r.offset + r.size)
        return { loadedRows, hasMore: loadedRows < total }
      }
      case 'countRows':
        return total
      case 'readRows':
        return rows(r.offset, Math.min(r.size, total - r.offset))
      default:
        return []
    }
  })
  await page.exposeFunction('resultCommand', (command: string, args: Record<string, unknown>) => {
    ipc.push({ command, args })
    return args.rows
  })
  await page.evaluate(() => {
    const t = (window as any).__TAURI_INTERNALS__
    const original = t.invoke
    t.invoke = (command: string, args: unknown) =>
      ['cancel_query', 'export_result'].includes(command)
        ? (window as any).resultCommand(command, args)
        : original(command, args)
  })
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText('SELECT id, name FROM customers')
  await page.keyboard.press('Meta+Enter')
  await expect(page.getByLabel('每批行数')).toHaveValue('500')
  const grid = page.locator('.grid-scroll:visible')
  const foot = page.locator('.result-foot:visible')
  const end = () =>
    grid.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
  const requests = (action: string) => calls.filter((r) => r.action === action)
  return { grid, foot, end, requests, ipc }
}

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

test('按需统计，追加时保留选区，获取全部后虚拟滚动并导出全部缓存行', async ({ page }) => {
  const { grid, foot, end, requests, ipc } = await setup(page, 3127)
  await expect(foot).toContainText('已加载 500 行')
  expect(requests('countRows')).toHaveLength(0)
  await grid.getByText('客户 3', { exact: true }).click()
  await foot.getByText('计算总行数').click()
  await expect(foot).toContainText('500 / 3,127 行')
  await foot.getByText('获取下一批').click()
  await expect(foot).toContainText('1,000 / 3,127 行')
  await expect(grid.locator('.sel')).toHaveText('客户 3')
  await foot.getByText('获取全部').click()
  await expect(foot).toContainText('共 3,127 行')
  await expect(foot).toContainText('已全部加载')
  expect(requests('fetchNext')).toHaveLength(6)
  await end()
  await expect(grid.getByText('客户 3127', { exact: true })).toBeVisible()
  expect(await grid.locator('tbody tr').count()).toBeLessThan(100)
  await grid.evaluate((el) => {
    el.scrollTop = 26 * 997
  })
  await expect(grid.getByText('客户 1001', { exact: true })).toBeVisible()
  await page.getByTitle('导出结果').click()
  await expect(page.locator('dialog')).toContainText('3127 行')
  await page.locator('dialog .primary').click()
  await expect
    .poll(() => ipc)
    .toContainEqual(
      expect.objectContaining({ command: 'export_result', args: expect.objectContaining({ rows: 3127 }) }),
    )
  expect(requests('query')).toHaveLength(1)
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('helios.history')))!)).toHaveLength(1)
})

test('滚动到底只请求下一批，自动加载和批次大小可设置，重新执行会关闭原结果', async ({ page }) => {
  const { foot, grid, end, requests } = await setup(page, 2000)
  await page.getByLabel('每批行数').selectOption('100')
  await end()
  await expect(foot).toContainText('已加载 600 行')
  expect(requests('fetchNext')).toHaveLength(1)
  await foot.getByLabel('自动加载').uncheck()
  await end()
  await expect(grid.getByText('客户 600', { exact: true })).toBeVisible()
  expect(requests('fetchNext')).toHaveLength(1)
  await page.getByTitle('运行选中内容或当前语句 (⌘↵)').click()
  await expect(foot).toContainText('已加载 100 行')
  expect(requests('closeResult')).toHaveLength(1)
  expect(requests('query')[1]).toMatchObject({ batchSize: 100 })
  expect(await page.evaluate(() => localStorage.getItem('helios.queryAutoFetch'))).toBe('false')
  await page.setViewportSize({ width: 900, height: 610 })
})

test('停止连续读取和取消统计分开处理，晚到响应不会覆盖已保留的结果', async ({ page }) => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const { foot, requests, ipc } = await setup(page, 3000, (r) => {
    if (r.action === 'fetchNext') return wait.then(() => ({ loadedRows: 1000, hasMore: true }))
    if (r.action === 'countRows') return wait.then(() => 3000)
  })
  await foot.getByText('计算总行数').click()
  await foot.getByText('取消统计').click()
  await foot.getByText('获取全部').click()
  await expect(foot).toContainText('正在获取全部')
  await foot.getByTitle('停止获取').click()
  release()
  await expect(foot).toContainText('已停止获取')
  await expect(foot).toContainText('已加载 500 行')
  expect(requests('fetchNext')).toHaveLength(1)
  await expect.poll(() => ipc.length).toBe(2)
  expect(ipc.map((i) => i.args.task)).toEqual([
    (requests('countRows')[0] as any).task,
    (requests('query')[0] as any).task,
  ])
  await expect(foot.getByText('获取下一批')).toHaveCount(0)
})

test('独立统计失败后仍能续取，真实末行覆盖此前统计值', async ({ page }) => {
  let count = 0
  const { foot } = await setup(page, 1001, (r) => {
    if (r.action === 'countRows') {
      if (!count++) throw Error('模拟统计超时')
      return 900
    }
  })
  await foot.getByText('计算总行数').click()
  await expect(page.getByRole('status')).toContainText('模拟统计超时')
  await foot.getByText('计算总行数').click()
  await expect(foot).toContainText('500 / 900 行')
  await foot.getByText('获取全部').click()
  await expect(foot).toContainText('共 1,001 行')
})

test('空结果直接标记 0 行，不显示写入信息或继续获取', async ({ page }) => {
  const { foot } = await setup(page, 0)
  await expect(foot).toContainText('共 0 行')
  await expect(page.getByText('暂无数据', { exact: true })).toBeVisible()
  await expect(foot.getByText('获取全部')).toHaveCount(0)
  await expect(foot.getByText('计算总行数')).toHaveCount(0)
})

test('百万行本地窗口可以到达末行，可以继续用键盘选中相邻行', async ({ page }) => {
  const { foot, grid, end } = await setup(page, 1_000_000)
  await foot.getByLabel('每批行数').selectOption('5000')
  await foot.getByText('获取全部').click()
  await expect(foot).toContainText('共 1,000,000 行')
  await end()
  await expect(grid.getByText('客户 1000000', { exact: true })).toBeInViewport()
  await grid.getByText('客户 1000000', { exact: true }).click()
  await page.keyboard.press('ArrowUp')
  await expect(grid.locator('td.sel')).toHaveText('客户 999999')
  await grid.evaluate((el) => {
    el.scrollTop = 0
  })
  await expect(grid.getByText('客户 1', { exact: true })).toBeInViewport()
})

test('获取全部展示统计进度，空闲到期后已加载行仍可查看', async ({ page }) => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.clock.install()
  const { foot, grid, end, requests } = await setup(page, 2000, (r) => {
    if (r.action === 'fetchNext' && r.offset === 500)
      return wait.then(() => ({ loadedRows: 1000, hasMore: true }))
  })
  await foot.getByText('计算总行数').click()
  await expect(foot).toContainText('500 / 2,000')
  await foot.getByText('获取全部').click()
  await expect(foot.getByLabel('获取进度')).toBeVisible()
  await expect(foot).toContainText('25%')
  release()
  await expect(foot).toContainText('已全部加载')
  await page.getByTitle('运行选中内容或当前语句 (⌘↵)').click()
  await expect(foot).toContainText('已加载 500 行')
  await page.clock.fastForward(61_000)
  await expect(foot).toContainText('空闲超时')
  await end()
  await expect(grid.getByText('客户 500', { exact: true })).toBeInViewport()
  expect(requests('fetchNext')).toHaveLength(3)
})

test('选整列会跨虚拟窗口读取本地缓存，按选中时已加载的范围统计和复制', async ({ page }) => {
  const { grid, foot, requests } = await setup(page, 1500)
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (s: string) => sessionStorage.setItem('text', s) },
    }),
  )
  await foot.getByText('获取下一批').click()
  await expect(foot).toContainText('1,000 行')
  await grid.locator('th b').first().click()
  const stats = foot.getByRole('button', { name: '选区统计' })
  await expect(stats).toContainText('求和 500500')
  await expect(stats).toContainText('均值 500.5')
  await page.keyboard.press('Meta+c')
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const lines = sessionStorage.getItem('text')?.split('\n')
        return [lines?.length, lines?.[0], lines?.at(-1)]
      }),
    )
    .toEqual([1000, '1', '1000'])
  expect(requests('query')).toHaveLength(1)
  expect(requests('fetchNext')).toHaveLength(1)
  expect(requests('countRows')).toHaveLength(0)
  await foot.getByText('获取下一批').click()
  await expect(foot).toContainText('共 1,500 行')
  await expect(stats).toContainText('求和 500500')
  await grid.locator('th b').first().click()
  await expect(stats).toContainText('求和 1125750')
})

test('跨批次复制在点击时请求剪贴板写入，缓存读完后提供完整文本', async ({ page }) => {
  const { grid, foot } = await setup(page, 701)
  await foot.getByText('获取下一批').click()
  await expect(foot).toContainText('共 701 行')
  await grid.locator('th b').first().click()
  await page.evaluate(() => {
    const request = (text: Promise<string>) => {
      if (!navigator.userActivation?.isActive && navigator.userActivation) throw Error('手势已失效')
      return text.then((value) => sessionStorage.setItem('clipboard', value))
    }
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async ([item]: ClipboardItem[]) =>
          request(item.getType('text/plain').then((blob) => blob.text())),
      },
    })
  })
  await foot.getByTitle('复制选区').click()
  await expect
    .poll(async () => page.evaluate(() => sessionStorage.getItem('clipboard')?.split('\n').at(-1)), {
      timeout: 1800,
    })
    .toBe('701')
})

test('超过五万格仍统计全部数值并提示中位数和去重限制', async ({ page }) => {
  const { grid, foot } = await setup(page, 50001)
  await foot.getByText('获取全部').click()
  await expect(foot).toContainText('已全部加载')
  await grid.locator('th b').first().click()
  const stats = foot.getByRole('button', { name: '选区统计' })
  await expect(stats).toContainText('求和 1250075001')
  await expect(stats).toContainText('均值 25001')
  await stats.click()
  const dialog = page.getByRole('dialog', { name: '选区统计' })
  await expect(dialog).toContainText('不计算中位数和去重数')
  await expect(dialog.getByRole('row').filter({ hasText: '合计' }).getByRole('cell')).toHaveText([
    '50001',
    '50001',
    '0',
    '1250075001',
    '25001',
    '1',
    '50001',
    '—',
    '—',
  ])
})
