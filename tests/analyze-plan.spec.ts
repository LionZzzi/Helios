import { test, expect, type Page } from '@playwright/test'
import { actual, cumulativeTime, parseExecutionPlan } from '../src/executionPlan'
import type { Kind, Request } from '../src/types'
import { connectTestSession } from './session'

const sql = 'SELECT o.id FROM orders o LEFT JOIN refunds r ON r.order_id = o.id'
const mysqlTree = `-> Nested loop left join  (cost=9062 rows=13879) (actual time=0.021..9.15 rows=42000 loops=1)
    -> Table scan on o  (cost=0.4..4204 rows=4.16e+4) (actual time=0.149..5.81 rows=42000 loops=1)
    -> Index lookup on r using ix_refunds_order (order_id=o.id)  (cost=0.25 rows=1)
        (actual time=35e-6..56e-6 rows=0.0165 loops=42000)
`
const pgPlan = [
  {
    'Execution Time': 15.49,
    'Planning Time': 0.113,
    Planning: { 'Shared Hit Blocks': 10, 'Shared Read Blocks': 2 },
    Plan: {
      'Node Type': 'Nested Loop',
      'Plan Rows': 125,
      'Actual Rows': 300,
      'Actual Loops': 1,
      'Actual Startup Time': 0,
      'Actual Total Time': 14.48,
      'Shared Hit Blocks': 718,
      'Shared Read Blocks': 8,
      'Shared Dirtied Blocks': 3,
      'Shared Written Blocks': 0,
      'Temp Read Blocks': 2,
      'Temp Written Blocks': 7,
      Plans: [
        {
          'Node Type': 'Index Scan',
          'Index Name': 'ix_refunds_order',
          'Relation Name': 'refunds',
          'Plan Rows': 1,
          'Actual Rows': 0.25,
          'Actual Loops': 300,
          'Actual Startup Time': 0.01,
          'Actual Total Time': 0.02,
          'Shared Hit Blocks': 700,
          'Local Read Blocks': 5,
        },
        {
          'Node Type': 'Seq Scan',
          'Relation Name': 'skipped',
          'Actual Loops': 0,
          'Actual Total Time': 0,
          'Actual Rows': 0,
        },
      ],
    },
  },
]
test('PostgreSQL 的整条语句、根节点和单次计时分开，缓冲区取原始计数', () => {
  const [root, lookup, skipped] = parseExecutionPlan({ columns: [], rows: [[JSON.stringify(pgPlan)]] })
  expect(root.summary).toMatchObject({
    executionTime: 15.49,
    planningTime: 0.113,
    planningBuffers: [{ pool: '共享', hit: 10, read: 2 }],
  })
  expect(root.buffers).toMatchObject([
    { pool: '共享', hit: 718, read: 8, dirtied: 3, written: 0 },
    { pool: '临时', read: 2, written: 7 },
  ])
  expect(lookup.buffers).toContainEqual(expect.objectContaining({ pool: '本地', read: 5 }))
  expect(cumulativeTime(root)).toBe(14.48)
  expect(cumulativeTime(lookup)).toBe(6)
  expect(cumulativeTime(skipped)).toBeUndefined()
  expect(actual(root.actualStartupTime)).toBe('0')
})

test('MySQL TREE 解析缩进、换行、科学记数法、缺少计时的 Hash 和未执行分支', () => {
  const tree =
    mysqlTree +
    `    -> Hash
        -> Table scan on unused  (cost=1 rows=2) (never executed)`
  const nodes = parseExecutionPlan({ columns: [], rows: [[tree]], sql })
  expect(nodes.map((n) => n.parent)).toEqual([undefined, 0, 0, 0, 3])
  expect(nodes[1]).toMatchObject({ kind: 'scan', target: 'orders AS o', rows: 41600, cost: 4204 })
  expect(nodes[2]).toMatchObject({
    kind: 'index',
    target: 'refunds AS r',
    index: 'ix_refunds_order',
    actualRows: 0.0165,
    actualLoops: 42000,
  })
  expect(actual(nodes[2].actualTotalTime)).toBe('0.000056')
  expect(actual(cumulativeTime(nodes[2]))).toBe('2.352')
  expect(nodes[3].actualLoops).toBeUndefined()
  expect(nodes[4].actualLoops).toBe(0)
  expect(cumulativeTime(nodes[4])).toBeUndefined()
})

type Query = Extract<Request, { action: 'query' }>
async function setup(page: Page, kind: Kind, reply: (r: Query) => unknown, statement = sql) {
  const queries: Query[] = []
  const transactions: string[] = []
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'transaction') transactions.push(r.op)
      if (r.action !== 'query') return []
      queries.push(r)
      const result = reply(r)
      return {
        sets: [
          {
            columns: [{ name: kind === 'postgres' ? 'QUERY PLAN' : 'EXPLAIN', ty: 'text' }],
            rows: [[typeof result === 'string' ? result : JSON.stringify(result)]],
            affected: 0,
          },
        ],
      }
    },
    kind,
  )
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText(statement)
  return { queries, transactions }
}
const measure = (page: Page) => page.getByTitle('实测执行计划 (ANALYZE)').click()
const confirm = (page: Page) => page.getByRole('button', { name: '确认实测' }).click()

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

test('预估仍为默认，实测确认使用原计划对应的 SQL，取消不执行，视图切换不重复执行', async ({ page }) => {
  const { queries } = await setup(page, 'postgres', (r) =>
    r.analyze ? pgPlan : [{ Plan: { 'Node Type': 'Result' } }],
  )
  await page.getByTitle('查看执行计划').click()
  const analyze = page.getByTitle('实测此计划的 SQL')
  await expect(analyze).toBeVisible()
  expect(queries[0].sql).toBe('EXPLAIN (FORMAT JSON) ' + sql)
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT 42')
  await analyze.click()
  const dialog = page.getByRole('dialog')
  const warning = dialog.getByRole('alert', { name: '警告' })
  await expect(warning.getByText('!!!', { exact: true })).toBeVisible()
  await expect(warning).toContainText('实际执行一次查询')
  await expect(warning).toContainText('可能增加数据库负载')
  await expect(dialog).toContainText('测试连接')
  await expect(dialog).not.toContainText(sql)
  await expect(dialog.locator('pre')).toHaveCount(0)
  await expect(dialog.locator('footer button')).toHaveText(['取消', '确认实测'])
  await expect(dialog.getByRole('checkbox', { name: /BUFFERS/ })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: /TIMING/ })).toBeChecked()
  await dialog.getByText('取消').click()
  await expect(dialog).toBeHidden()
  expect(queries).toHaveLength(1)
  await analyze.click()
  await confirm(page)
  const summary = page.getByLabel('实测摘要')
  await expect(summary).toContainText('15.49 ms')
  await expect(summary).toContainText('0.113 ms')
  await expect(summary).toContainText('718')
  expect(queries[1]).toMatchObject({
    analyze: true,
    confirmed: true,
    sql: 'EXPLAIN (ANALYZE, BUFFERS TRUE, TIMING TRUE, FORMAT JSON) ' + sql,
  })
  await summary.getByRole('button', { name: /BUFFERS/ }).click()
  const details = page.getByLabel('节点详情')
  await expect(details.getByRole('table', { name: /执行 BUFFERS/ })).toContainText('临时')
  await expect(details.getByRole('table', { name: /规划 BUFFERS/ })).toContainText('10')
  const tree = page.getByLabel('执行计划树')
  await expect(tree.getByText('未执行')).toBeVisible()
  await tree.getByText('refunds', { exact: true }).click()
  await expect(details).toContainText('6 ms')
  await expect(details).toContainText('0.02 ms')
  await expect(details.getByRole('table')).toHaveCount(1)
  await page.getByTitle('流程图', { exact: true }).click()
  await expect(page.getByLabel('执行计划流程图')).toContainText('0.25 行 × 300 次')
  await page.locator('.result-tabs button').click()
  await expect(page.locator('.results')).toContainText('Execution Time')
  expect(queries).toHaveLength(2)
})

test('关闭 BUFFERS 与 TIMING 后仍有语句总耗时和行数，保留零值', async ({ page }) => {
  const { queries } = await setup(page, 'postgres', () => [
    {
      'Execution Time': 0.001,
      'Planning Time': 0,
      Plan: { 'Node Type': 'Result', 'Actual Rows': 0, 'Actual Loops': 1 },
    },
  ])
  await measure(page)
  await page.getByRole('checkbox', { name: /BUFFERS/ }).uncheck()
  await page.getByRole('checkbox', { name: /TIMING/ }).uncheck()
  await confirm(page)
  const summary = page.getByLabel('实测摘要')
  await expect(summary).toContainText('0.001 ms')
  await expect(summary).not.toContainText('BUFFERS')
  await expect(summary).toContainText('无节点计时')
  await expect(page.getByLabel('执行计划树')).not.toContainText('累计耗时')
  expect(queries[0].sql).toBe('EXPLAIN (ANALYZE, BUFFERS FALSE, TIMING FALSE, FORMAT JSON) ' + sql)
})

test('MySQL 实测使用 TREE，独立于手动事务，窄窗口保留累计耗时列', async ({ page }) => {
  const { queries, transactions } = await setup(page, 'mysql', () => mysqlTree)
  await page.getByTitle('开启手动事务').click()
  await page.getByTitle('提交事务').waitFor()
  await measure(page)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toContainText('!!!')
  await expect(dialog.getByRole('alert')).toContainText('未提交的更改')
  await expect(dialog).not.toContainText(sql)
  await expect(dialog.locator('footer button')).toHaveText(['取消', '确认实测'])
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await confirm(page)
  const summary = page.getByLabel('实测摘要')
  await expect(summary).toContainText('根节点耗时')
  await expect(summary).toContainText('9.15 ms')
  await expect(summary).not.toContainText('BUFFERS')
  expect(queries[0].sql).toBe('EXPLAIN ANALYZE FORMAT=TREE ' + sql)
  expect(queries[0].transaction).toBeUndefined()
  await page.setViewportSize({ width: 880, height: 560 })
  const tree = page.getByLabel('执行计划树')
  await expect(tree.getByText('累计耗时 ms')).toBeInViewport({ ratio: 1 })
  await tree.getByText('refunds AS r').click()
  await expect(page.getByLabel('节点详情')).toContainText('0.000056 ms')
  await expect(page.getByTitle('提交事务')).toBeVisible()
  expect(transactions).toEqual(['begin'])
})

test('实测失败不重试或退出已有手动事务，写入及多语句不会进入确认步骤', async ({ page }) => {
  const { queries, transactions } = await setup(
    page,
    'postgres',
    () => {
      throw Error('模拟实测超时')
    },
    'DELETE FROM orders',
  )
  await measure(page)
  await expect(page.getByRole('status')).toContainText('仅支持单条只读')
  const editor = page.getByLabel('SQL 编辑器')
  await editor.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT 2; SELECT 3')
  await page.keyboard.press('Meta+a')
  await measure(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(queries).toHaveLength(0)
  await page.getByTitle('开启手动事务').click()
  await page.getByTitle('提交事务').waitFor()
  await editor.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('SELECT 1')
  await measure(page)
  await confirm(page)
  await expect(page.locator('.query-error')).toContainText('模拟实测超时')
  await expect(page.getByTitle('提交事务')).toBeEnabled()
  expect(queries).toHaveLength(1)
  expect(transactions).toEqual(['begin'])
})

test('从预估计划实测时复用原语句的参数，按新 EXPLAIN 前缀重定位并允许修改', async ({ page }) => {
  const { queries } = await setup(page, 'postgres', () => pgPlan, 'SELECT :id::int')
  await page.getByTitle('查看执行计划').click()
  const params = page.getByRole('dialog', { name: '执行参数' })
  await params.getByLabel(':id 的值').fill('42')
  await params.getByRole('button', { name: '执行', exact: true }).click()
  await page.getByTitle('实测此计划的 SQL').click()
  await confirm(page)
  await expect(params.getByLabel(':id 的值')).toHaveValue('42')
  await params.getByLabel(':id 的值').fill('43')
  await params.getByRole('button', { name: '执行', exact: true }).click()
  await expect.poll(() => queries.length).toBe(2)
  for (const [i, q] of queries.entries()) {
    expect(q.parameters).toMatchObject([
      { name: ':id', kind: 'integer', value: i ? '43' : '42', positions: [q.sql.indexOf(':id')] },
    ])
  }
})
