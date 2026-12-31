import { test, expect, type Page } from '@playwright/test'
import { estimate, parseExecutionPlan } from '../src/executionPlan'
import type { Kind } from '../src/types'
import { connectTestSession } from './session'

const query = 'SELECT o.id FROM orders o JOIN customers AS c ON c.id=o.customer_id WHERE o.status=1'
const orders = {
  table_name: 'o',
  access_type: 'ALL',
  rows_examined_per_scan: 42714,
  rows_produced_per_join: 1423,
  filtered: '3.33',
  attached_condition: '(o.status = 1)',
  possible_keys: ['idx_customer'],
  used_columns: ['customer_id', 'status'],
  cost_info: { prefix_cost: '4311.65' },
}
const customers = {
  table_name: 'c',
  access_type: 'eq_ref',
  key: 'PRIMARY',
  ref: ['demo.o.customer_id'],
  rows_examined_per_scan: 1,
  rows_produced_per_join: 1423,
  cost_info: { prefix_cost: '4809.93' },
}
const mysql = {
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '4809.93' },
    nested_loop: [{ table: orders }, { table: customers }],
  },
}
const postgres = [
  {
    Plan: {
      'Node Type': 'Hash Join',
      'Join Type': 'Left',
      'Hash Cond': '(o.customer_id = c.id)',
      'Plan Rows': 18,
      'Total Cost': 203.4,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Relation Name': 'orders',
          Alias: 'o',
          'Plan Rows': 18,
          Filter: 'status = ' + '9'.repeat(200),
        },
        {
          'Node Type': 'Hash',
          Plans: [
            {
              'Node Type': 'Index Only Scan',
              'Relation Name': 'customers',
              Alias: 'c',
              'Index Name': 'customers_pkey',
              'Index Cond': '(id > 0)',
              'Plan Rows': 500,
            },
          ],
        },
      ],
    },
  },
]
function parse(plan: unknown, sql = query) {
  return parseExecutionPlan({ columns: [], rows: [[JSON.stringify(plan)]], sql })
}

test('MySQL 连接的输入、扫描与输出分别保留，元数据和窗口描述不形成伪节点', () => {
  const nodes = parse({
    query_block: {
      windowing: {
        windows: [
          { functions: ['sum'], using_filesort: true, frame_buffer: { using_temporary_table: true } },
        ],
        ...mysql.query_block,
        select_list_subqueries: [
          { dependent: true, query_block: { select_id: 2, table: { ...orders, table_name: 'refunds' } } },
        ],
      },
    },
  })
  expect(nodes.map((n) => n.operator)).toEqual([
    'query_block',
    'windowing',
    'nested_loop',
    'ALL',
    'eq_ref',
    'query_block',
    'ALL',
  ])
  expect(nodes[1]).toMatchObject({ filesort: true, temporary: true, children: [2, 5] })
  expect(nodes[1].details).toContainEqual(['窗口函数', 'sum'])
  expect(nodes[2].children).toEqual([3, 4])
  expect(nodes[3]).toMatchObject({
    kind: 'scan',
    target: 'orders AS o',
    examined: 42714,
    rows: 1423,
    cost: 4311.65,
  })
  expect(nodes[3].details).toContainEqual(['候选索引', 'idx_customer'])
  expect(nodes[3].costLabel).toBe('前缀成本')
  expect(nodes[4]).toMatchObject({
    kind: 'index',
    target: 'customers AS c',
    index: 'PRIMARY',
    examined: 1,
    rows: 1423,
  })
  expect(nodes[6].parent).toBe(5)
})

test('物化查询与 UNION 分支按数据库层级展示，重复的别名不猜测来源', () => {
  const branch = { query_block: { table: orders } }
  const nodes = parse(
    {
      query_block: {
        union_result: {
          query_specifications: [
            branch,
            {
              query_block: {
                table: {
                  table_name: 't',
                  access_type: 'ALL',
                  materialized_from_subquery: { using_temporary_table: true, ...branch },
                },
              },
            },
          ],
        },
      },
    },
    'SELECT * FROM sales o UNION SELECT * FROM (SELECT * FROM refunds o) AS t',
  )
  expect(nodes.map((n) => n.depth)).toEqual([0, 1, 2, 3, 2, 3, 4, 5])
  expect(nodes[6]).toMatchObject({ title: '物化子查询', temporary: true })
  expect(nodes[7].target).toBe('o')
  expect(parse(mysql, "SELECT 'FROM bogus o' FROM `demo`.`orders` AS `o` /* JOIN bad o */")[2].target).toBe(
    'demo.orders AS o',
  )
})

test('MySQL JSON v2 保留零值与小数，识别重复出现的投影子查询', () => {
  const subquery = {
    subquery: true,
    heading: 'Select #2',
    operation: 'Aggregate: count(0)',
    access_type: 'aggregate',
    inputs: [
      {
        access_type: 'index',
        index_access_type: 'index_lookup',
        index_name: 'ix',
        table_name: 'orders',
        estimated_rows: 0.02,
      },
    ],
  }
  const nodes = parse({
    access_type: 'limit',
    operation: 'Limit: 1 row(s)',
    inputs: [
      {
        access_type: 'window',
        operation: 'Window aggregate',
        inputs: [
          {
            access_type: 'table',
            table_name: 'customers',
            alias: 'c',
            estimated_rows: 0,
            estimated_total_cost: 0,
          },
          subquery,
        ],
      },
    ],
    inputs_from_select_list: [subquery],
  })
  expect(nodes.map((n) => n.kind)).toEqual(['filter', 'group', 'scan', 'group', 'index'])
  expect(nodes[2]).toMatchObject({ target: 'customers AS c', rows: 0, cost: 0 })
  expect(estimate(nodes[2].cost)).toBe('0')
  expect(estimate(nodes[1].cost)).toBe('—')
  expect(estimate(nodes[4].rows)).toBe('0.02')
  const distinct = parse({
    access_type: 'materialize',
    operation: 'Temporary table with deduplication',
    temp_table: true,
    inputs: [{ access_type: 'join', join_algorithm: 'hash', hash_condition: ['o.status = c.region'] }],
  })
  expect(distinct[0].temporary).toBe(true)
  expect(distinct[1].details).toContainEqual(['哈希条件', 'o.status = c.region'])
})

test('PostgreSQL 不把输出行数当作扫描量，保留别名、排序、分组、连接和索引条件', () => {
  const nodes = parse([
    {
      Plan: {
        'Node Type': 'Sort',
        'Sort Key': ['id DESC', 'created_at'],
        Plans: [{ 'Node Type': 'Aggregate', 'Group Key': ['id'], Plans: [postgres[0].Plan] }],
      },
    },
  ])
  expect(nodes.map((n) => n.parent)).toEqual([undefined, 0, 1, 2, 2, 4])
  expect(nodes[0].details).toContainEqual(['排序键', 'id DESC, created_at'])
  expect(nodes[1].details).toContainEqual(['分组键', 'id'])
  expect(nodes[2].details).toContainEqual(['哈希条件', '(o.customer_id = c.id)'])
  expect(nodes[3].examined).toBeUndefined()
  expect(nodes[5]).toMatchObject({
    kind: 'index',
    index: 'customers_pkey',
    target: 'customers AS c',
    rows: 500,
  })
  expect(nodes[5].details).toContainEqual(['索引条件', '(id > 0)'])
})

test('表格计划保留父子关系，空结果或损坏的 JSON 不会伪装成单节点计划', () => {
  const nodes = parseExecutionPlan({
    columns: [],
    rows: [
      ['3', '0', '0', 'SUBQUERY'],
      ['5', '3', '0', 'SCAN items'],
    ],
  })
  expect(nodes[0].children).toEqual([1])
  expect(nodes[1]).toMatchObject({ parent: 0, title: 'SCAN items' })
  for (const rows of [[], [['{"query_block":']], [['{}']], [[null]]])
    expect(parseExecutionPlan({ columns: [], rows })).toEqual([])
})

async function openPlan(page: Page, kind: Kind, plan: unknown) {
  const queries: string[] = []
  await connectTestSession(
    page,
    (r) => {
      if (r.action !== 'query') return []
      queries.push(r.sql)
      return {
        sets: [
          {
            columns: [{ name: kind === 'mysql' ? 'EXPLAIN' : 'QUERY PLAN', ty: 'json' }],
            rows: [[JSON.stringify(plan)]],
            affected: 0,
          },
        ],
      }
    },
    kind,
  )
  await page.getByRole('banner').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText(query)
  await page.getByTitle('查看执行计划').click()
  await expect(page.locator('.plan')).toBeVisible()
  return queries
}

test('概览和搜索能定位折叠分支，树、流程图与原始结果切换不会重跑查询', async ({ page }) => {
  const queries = await openPlan(page, 'mysql', mysql)
  const area = page.locator('.plan')
  const tree = area.getByLabel('执行计划树')
  const details = area.getByLabel('节点详情')
  const overview = area.getByRole('region', { name: '表访问概览' })
  await expect(overview.getByRole('button').filter({ hasText: 'orders' })).toContainText('42,714')
  await area.getByTitle('折叠全部').click()
  await expect(tree.locator('.step')).toHaveCount(1)
  await overview.getByText('orders AS o').click()
  await expect(tree.getByText('orders AS o')).toBeInViewport()
  await expect(details).toContainText('1,423')
  await expect(details).toContainText('(o.status = 1)')
  await expect(details).toContainText('3.33%')
  const search = area.getByLabel('搜索计划节点')
  await search.fill('primary')
  await search.press('Enter')
  await expect(details).toContainText('customers AS c')
  await expect(details).toContainText('demo.o.customer_id')
  await area.getByTitle('最大化执行计划').click()
  await expect(page.getByLabel('SQL 编辑器')).toBeHidden()
  await area.getByTitle('流程图', { exact: true }).click()
  const chart = area.getByLabel('执行计划流程图')
  await expect(chart.getByRole('button', { pressed: true })).toContainText('customers AS c')
  await area.getByTitle('适应画布').click()
  const scan = chart.getByRole('button').filter({ hasText: 'orders AS o' })
  await expect(scan).toContainText('输出 1,423 行')
  expect(
    await scan.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
  ).toBe(true)
  await chart.getByText('orders AS o').click()
  await expect(details).toContainText('orders AS o')
  await page.locator('.result-tabs button').click()
  await expect(page.locator('.results')).toContainText('query_block')
  await page.locator('.result-bar').getByText('执行计划').click()
  await expect(chart).toBeVisible()
  await area.getByTitle('计划树', { exact: true }).click()
  await expect(tree.getByRole('button', { pressed: true })).toContainText('orders AS o')
  await area.getByTitle('还原编辑器').click()
  await expect(page.getByLabel('SQL 编辑器')).toBeVisible()
  expect(queries).toEqual(['EXPLAIN FORMAT=JSON ' + query])
  expect(await page.pageErrors()).toEqual([])
})

test('PostgreSQL 在窄窗口中可查看完整条件、定位连接和关闭侧栏', async ({ page }) => {
  const queries = await openPlan(page, 'postgres', postgres)
  const area = page.locator('.plan')
  await expect(area.getByText('每次扫描')).toHaveCount(0)
  await area.getByTitle('逐个定位连接').click()
  const details = area.getByLabel('节点详情')
  await expect(details).toContainText('(o.customer_id = c.id)')
  await page.setViewportSize({ width: 880, height: 560 })
  await details.getByText('orders AS o').click()
  await expect(details).toContainText('9'.repeat(200))
  expect(
    await details.locator('.details').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await details.getByTitle('关闭计划侧栏').click()
  await expect(details).toBeHidden()
  await area.getByTitle('表访问概览', { exact: true }).click()
  await area.locator('.accesses button').first().click()
  await expect(details).toContainText('customers_pkey')
  await details.getByTitle('返回表访问概览').click()
  await expect(area.locator('.accesses')).toBeVisible()
  expect(queries).toEqual(['EXPLAIN (FORMAT JSON) ' + query])
  expect(await page.pageErrors()).toEqual([])
})
