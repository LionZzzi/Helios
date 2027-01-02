import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'
import { diagram, joinSql, neighbors, tableId, type Catalog } from '../src/er/model'
import { arrange, cardWidth, route } from '../src/er/layout'
import { exportSvg } from '../src/er/svg'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function openFromTree(page: Page, label: string) {
  await page.locator('.tree').getByText(label, { exact: true }).click({ button: 'right' })
  await button(page, '查看 ER 图').click()
}
const erTab = (page: Page, title: string) => page.getByRole('tab').filter({ hasText: 'ER · ' + title })
function sample(db = 'main'): Catalog {
  const catalog: Catalog = { columns: [], keys: [], foreignKeys: [] }
  for (const [name, desc, fields] of [
    ['customers', '客户档案', ['id', 'name', 'email', 'created_at']],
    ['orders', '销售订单', ['id', 'customer_id', 'status', 'total', 'created_at']],
    ['order_items', '订单明细', ['order_id', 'product_id', 'quantity', 'unit_price']],
    ['payments', '支付记录', ['id', 'order_id', 'amount', 'paid_at']],
    ['addresses', '收货地址', ['id', 'customer_id', 'city', 'street']],
    ['audit_log', '操作日志', ['id', 'message']],
  ] as const) {
    for (const [i, column] of fields.entries()) {
      const type = column.endsWith('id')
        ? 'bigint'
        : column.endsWith('_at')
          ? 'timestamp'
          : ['unit_price', 'amount', 'total'].includes(column)
            ? 'decimal(12,2)'
            : column === 'quantity'
              ? 'integer'
              : 'varchar(80)'
      catalog.columns.push([
        db,
        name,
        column,
        type,
        column === 'email' ? 'YES' : 'NO',
        column === 'status' ? '订单状态' : null,
        i ? null : desc,
      ])
      if (!i || (name === 'order_items' && column === 'product_id'))
        catalog.keys.push([db, name, 'PRIMARY', column, 'PK'])
    }
  }
  for (const [table, col, parent] of [
    ['orders', 'customer_id', 'customers'],
    ['order_items', 'order_id', 'orders'],
    ['payments', 'order_id', 'orders'],
    ['addresses', 'customer_id', 'customers'],
  ])
    catalog.foreignKeys.push([
      db,
      table,
      'fk_' + table + '_' + parent,
      col,
      db,
      parent,
      'id',
      'CASCADE',
      'RESTRICT',
      'NONE',
      'PRIMARY',
    ])
  return catalog
}

test('复合外键按约束和序号配对，引用完整唯一键才推算一对一，保留同名表和自引用', () => {
  const data: Catalog = {
    columns: [
      ['a', 'orders', 'buyer', 'int', 'YES', null, null],
      ['a', 'orders', 'org', 'int', 'NO', null, null],
      ['a', 'orders', 'item', 'int', 'NO', null, 'hidden'],
      ['b', 'orders', 'id', 'int', 'NO', null, null],
      ['b', 'orders', 'org', 'int', 'NO', null, null],
    ],
    keys: [
      ['a', 'orders', 'pk', 'org', 'PK'],
      ['a', 'orders', 'pk', 'item', 'PK'],
      ['a', 'orders', 'expr', 'buyer', 'UK'],
      ['a', 'orders', 'expr', null, 'UK'],
      ['b', 'orders', 'pk', 'org', 'PK'],
      ['b', 'orders', 'pk', 'id', 'PK'],
    ],
    foreignKeys: [
      ['a', 'orders', 'ref', 'org', 'b', 'orders', 'org', 'c', 'n', 's'],
      ['a', 'orders', 'ref', 'buyer', 'b', 'orders', 'id', 'c', 'n', 's'],
      ['a', 'orders', 'self', 'buyer', 'a', 'orders', 'item', 'a', 'a', 's'],
      ['a', 'orders', 'invisible', 'buyer', 'z', 'orders', 'id', 'a', 'a', 's'],
    ],
  }
  let model = diagram(data)
  expect(model.tables.size).toBe(2)
  expect(model.omitted).toBe(1)
  expect(model.relations).toHaveLength(2)
  const r = model.relations[0]
  expect(r).toMatchObject({ source: '0..N', target: '0..1', update: 'CASCADE', remove: 'SET NULL' })
  expect(r.pairs).toEqual([
    ['org', 'org'],
    ['buyer', 'id'],
  ])
  expect(joinSql('postgres', r)).toBe(
    'SELECT a.*, b.*\nFROM "a"."orders" AS a\nJOIN "b"."orders" AS b\n  ON a."org" = b."org"\n AND a."buyer" = b."id";',
  )
  const layout = arrange([...model.tables.values()], model.relations, 'keys', {})
  const g = route(layout, model.relations)
  expect(g.wires).toHaveLength(3)
  expect(g.wires[2].start.x).toBe(g.wires[2].end.x)
  expect(g.wires[2].d).not.toContain('NaN')
  data.keys.push(['a', 'orders', 'uq', 'buyer', 'UK'])
  data.foreignKeys[0][9] = 'f'
  model = diagram(data)
  expect(model.relations[0]).toMatchObject({ source: '0..1', target: '1' })
  expect(model.tables.get(tableId('a', 'orders'))!.relations).toHaveLength(2)
})

test('双向邻居不会混入孤表，图有环能布局，导出不会把表注释当成 SVG 标记', () => {
  const data = sample()
  data.foreignKeys.push([
    'main',
    'customers',
    'cycle',
    'id',
    'main',
    'orders',
    'id',
    'CASCADE',
    'RESTRICT',
    'NONE',
  ])
  const { tables, relations } = diagram(data)
  const orders = tables.get(tableId('main', 'orders'))!
  expect(neighbors(orders, 1).size).toBe(4)
  expect(neighbors(orders, 2).size).toBe(5)
  const layout = arrange([...tables.values()], relations, 'all', {
    [orders.id]: '<script>alert(1)</script> & text',
  })
  for (const a of layout)
    for (const b of layout)
      if (a !== b && Math.abs(a.x - b.x) < cardWidth)
        expect(a.y + a.height <= b.y || b.y + b.height <= a.y).toBeTruthy()
  const svg = exportSvg(route(layout, relations), false)
  expect(svg).toContain('&lt;script&gt;')
  expect(svg).not.toContain('<script>')
})

test('对象树按表查看双向关系，切换展示层级、选列和查看关系 SQL，打开查询不执行', async ({ page }) => {
  const reads: string[] = []
  await connectTestSession(page, (r, db) => {
    if (r.action === 'objects') return [['orders', 'BASE TABLE']]
    reads.push(r.action)
    if (r.action === 'erDiagram') return sample(db)
    if (r.action === 'catalog' || r.action === 'joinKeys') return []
    throw Error(r.action)
  })
  await page.locator('.tree').getByText('orders', { exact: true }).click({ button: 'right' })
  await button(page, '查看 ER 图').click()
  const canvas = page.getByLabel('ER 画布')
  await expect(canvas.locator('.entity')).toHaveCount(4)
  await expect(canvas.locator('.wire')).toHaveCount(3)
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('main.orders')
  await button(page, '2 层').click()
  await expect(canvas.locator('.entity')).toHaveCount(5)
  await button(page, '1 层').click()
  await button(page, '仅键列').click()
  await expect(button(page, '字段 main.orders.status')).toHaveCount(0)
  await button(page, '仅表名').click()
  await expect(canvas.locator('.column')).toHaveCount(0)
  await button(page, '全部字段').click()
  await button(page, '字段 main.orders.customer_id').click()
  await expect(canvas.locator('.column.lit')).toHaveCount(2)
  await expect(canvas.locator('.wire.active')).toHaveCount(1)
  await button(page, '查看关系 fk_orders_customers').click()
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('ON DELETE')
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('0..N')
  await expect(page.getByLabel('ER 详情', { exact: true }).locator('pre')).toContainText(
    'a.`customer_id` = b.`id`',
  )
  await button(page, '在查询页打开').click()
  await expect(page.locator('.query .cm-content').first()).toContainText('JOIN `main`.`customers`')
  await erTab(page, 'orders@main').click()
  await expect(canvas.locator('.entity')).toHaveCount(4)
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('fk_orders_customers')
  expect(reads.filter((r) => r === 'erDiagram')).toHaveLength(1)
  expect(reads).not.toContain('query')
  expect(await page.pageErrors()).toEqual([])
})

test('搜索字段、创建并移除虚拟关系、保存手动布局和 SVG，支持小窗口', async ({ page }) => {
  const data = sample()
  let svg = ''
  await page.exposeFunction('saveTestFile', (text: string) => {
    svg = text
    return true
  })
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return []
    if (r.action === 'erDiagram') return data
    throw Error(r.action)
  })
  const click = (s: string) => button(page, s).click({ timeout: 4000 })
  await openFromTree(page, 'main')
  const canvas = page.getByLabel('ER 画布')
  await expect(canvas.locator('.entity')).toHaveCount(6)
  await click('选表和搜索')
  await click('有关联')
  await expect(canvas.locator('.entity')).toHaveCount(5)
  await click('仅键列')
  await page.keyboard.press('Control+f')
  const input = page.getByLabel('搜索表、字段或备注')
  await expect(input).toBeFocused()
  await input.fill('订单状态')
  await input.press('Enter')
  await expect(button(page, '字段 main.orders.status')).toHaveClass(/chosen/)
  await expect(input).toHaveCount(0)
  await click('添加虚拟关系')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('关系名称').fill('订单日志')
  await dialog.getByLabel('被引用表').selectOption(tableId('main', 'audit_log'))
  await dialog.getByLabel('引用字段 1', { exact: true }).selectOption('id')
  await dialog.getByLabel('被引用字段 1').selectOption('id')
  await click('添加关系')
  await expect(canvas.locator('.virtual')).toHaveCount(1)
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('虚拟关系 · 仅本机')
  await click('导出 SVG')
  await expect.poll(() => svg).toContain('stroke-dasharray="6 5"')
  expect(svg).toContain('订单日志')
  expect(
    await page.evaluate(
      (s) => new DOMParser().parseFromString(s, 'image/svg+xml').querySelector('parsererror')?.textContent,
      svg,
    ),
  ).toBeUndefined()
  await click('删除虚拟关系')
  await click('删除')
  await expect(canvas.locator('.virtual')).toHaveCount(0)
  await page.getByTitle('编辑本机注释').click()
  await page.getByLabel('本机注释', { exact: true }).fill('核对订单金额')
  await click('保存注释')
  await expect(canvas).toContainText('核对订单金额')
  await page.getByTitle('收起详情').click()
  await click('选表和搜索')
  await click('清空')
  await page.getByLabel('显示 main.orders').check()
  await click('选表和搜索')
  await expect(canvas.locator('.entity')).toHaveCount(1)
  const head = button(page, '表 main.orders')
  const initial = await head.boundingBox()
  await page.mouse.move(initial!.x + 45, initial!.y + 20)
  await page.mouse.down()
  await page.mouse.move(initial!.x + 95, initial!.y + 60, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await head.boundingBox())!.x - initial!.x).toBeGreaterThan(44)
  const position = await head.locator('..').evaluate((el) => (el as HTMLElement).style.left)
  await click('保存视图')
  await click('选表和搜索')
  await click('全部')
  await expect(canvas.locator('.entity')).toHaveCount(6)
  await click('恢复已存视图')
  await click('选表和搜索')
  await expect(canvas.locator('.entity')).toHaveCount(1)
  await expect(head.locator('..')).toHaveCSS('left', position)
  await page.setViewportSize({ width: 880, height: 560 })
  await head.click()
  await expect(page.getByLabel('ER 详情', { exact: true })).toBeInViewport()
  await expect(button(page, '导出 SVG')).toBeInViewport()
  expect(await page.pageErrors()).toEqual([])
})

test('切库忽略迟到的目录，刷新出错可重试，断开连接清空 ER 图', async ({ page }) => {
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  let fail = false
  const reads: string[] = []
  await connectTestSession(
    page,
    async (r, db) => {
      if (r.action === 'erDiagram') {
        reads.push(db)
        if (db === 'main') await hold
        if (fail && db === 'reporting') throw Error('catalog denied')
        return sample(db)
      }
      if (r.action === 'schemas') return [['public']]
      if (r.action === 'objects') return []
      throw Error(r.action)
    },
    'postgres',
    ['main', 'reporting'],
  )
  await openFromTree(page, 'main')
  await expect.poll(() => reads).toEqual(['main'])
  await openFromTree(page, 'reporting')
  await expect(page.getByRole('tab')).toHaveCount(2)
  await expect(button(page, '表 reporting.orders')).toBeVisible()
  release()
  fail = true
  await button(page, '刷新 ER 图').click()
  await expect(page.getByRole('alert')).toContainText('catalog denied')
  await expect(button(page, '表 reporting.orders')).toBeVisible()
  fail = false
  await button(page, '重试').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(button(page, '表 main.orders')).toHaveCount(0)
  expect(reads).toEqual(['main', 'reporting', 'reporting', 'reporting'])
  await erTab(page, 'main').click()
  await expect(button(page, '表 main.orders')).toBeVisible()
  await expect(button(page, '表 reporting.orders')).toHaveCount(0)
  await page.locator('.tree-row.root').click({ button: 'right' })
  await page.locator('.db-menu').getByText('断开连接', { exact: true }).click()
  await expect(page.getByRole('tab')).toHaveCount(0)
  await expect(page.locator('.tree').getByText('ER 图', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('ER 画布')).toHaveCount(0)
  expect(await page.pageErrors()).toEqual([])
})

test('点选连线高亮复合键，平移保留详情，外键跨模式可定位到各自同名表', async ({ page }) => {
  const data: Catalog = {
    columns: [
      ['store', 'records', 'id', 'int', 'NO', null, null],
      ['store', 'records', 'tenant', 'int', 'NO', null, null],
      ['archive', 'records', 'record_id', 'int', 'NO', null, null],
      ['archive', 'records', 'tenant', 'int', 'NO', null, null],
    ],
    keys: [
      ['store', 'records', 'pk', 'tenant', 'PK'],
      ['store', 'records', 'pk', 'id', 'PK'],
    ],
    foreignKeys: [
      ['archive', 'records', 'ref', 'tenant', 'store', 'records', 'tenant', 'c', 'n', 's'],
      ['archive', 'records', 'ref', 'record_id', 'store', 'records', 'id', 'c', 'n', 's'],
    ],
  }
  await connectTestSession(
    page,
    (r) => {
      if (r.action === 'erDiagram') return data
      if (r.action === 'schemas') return [['store'], ['archive']]
      if (r.action === 'objects') return [['records', 'BASE TABLE']]
      throw Error(r.action)
    },
    'postgres',
  )
  await page.locator('.tree').getByText('archive', { exact: true }).click({ button: 'right' })
  await button(page, '查看 ER 图').click()
  await expect(page.getByLabel('ER 模式')).toHaveValue('archive')
  const canvas = page.getByLabel('ER 画布')
  await expect(canvas.locator('.entity')).toHaveCount(1)
  await button(page, '表 archive.records').click()
  await button(page, '聚焦关联表').click()
  await expect(page.getByLabel('ER 模式')).toHaveValue('')
  await expect(canvas.locator('.wire')).toHaveCount(2)
  await canvas.getByRole('button', { name: '关系 ref' }).first().click({ timeout: 3000 })
  await expect(canvas.locator('.column.lit')).toHaveCount(4)
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('关联字段 · 2 对')
  await expect(page.getByLabel('ER 详情', { exact: true }).locator('pre')).toContainText(
    'AND a."record_id" = b."id"',
  )
  const bounds = await canvas.boundingBox()
  const pos = await button(page, '表 archive.records').boundingBox()
  await page.mouse.move(bounds!.x + 20, bounds!.y + 20)
  await page.mouse.down()
  await page.mouse.move(bounds!.x + 70, bounds!.y + 65, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(async () => (await button(page, '表 archive.records').boundingBox())!.y - pos!.y)
    .toBeGreaterThan(40)
  await expect(page.getByLabel('ER 详情', { exact: true })).toContainText('关联字段 · 2 对')
  await page.getByTitle('小地图', { exact: true }).click()
  await expect(page.getByRole('group', { name: 'ER 小地图' })).toBeVisible()
  await page.getByTitle('适应画布 (0)').click()
  expect(await page.pageErrors()).toEqual([])
})

test('MySQL 仅获准查看复合外键的一列时，不把残缺关系拼成 JOIN', () => {
  const data = sample()
  data.keys.push(['main', 'customers', 'uq_org', 'id', 'UK'], ['main', 'customers', 'uq_org', 'name', 'UK'])
  data.foreignKeys[0][10] = 'uq_org'
  const { omitted, relations } = diagram(data)
  expect(omitted).toBe(1)
  expect(relations.some((r) => r.name === 'fk_orders_customers')).toBe(false)
})

test('一对表多条外键在仅表名时仍能分别选取，带点和引号的标识符分别引用', () => {
  const data = sample('d.b')
  data.columns.push(['d.b', 'orders', 'backup`id', 'bigint', 'YES', null, null])
  data.foreignKeys.push([
    'd.b',
    'orders',
    'fk_backup',
    'backup`id',
    'd.b',
    'customers',
    'id',
    'RESTRICT',
    'RESTRICT',
    'NONE',
    'PRIMARY',
  ])
  const { tables, relations } = diagram(data)
  const g = route(arrange([...tables.values()], relations, 'tables', {}), relations)
  const pair = g.wires.filter((w) => w.relation.from.name === 'orders')
  expect(pair).toHaveLength(2)
  expect(pair[0].d).not.toBe(pair[1].d)
  const sql = joinSql('mysql', pair[1].relation)
  expect(sql).toContain('FROM `d.b`.`orders` AS a')
  expect(sql).toContain('a.`backup``id` = b.`id`')
})

test('空库和无外键表可见，本机注释及视图按库隔离，重连后按新目录恢复', async ({ page }) => {
  await connectTestSession(
    page,
    (r, db) => {
      if (r.action === 'objects') return []
      if (r.action !== 'erDiagram') throw Error(r.action)
      return db === 'empty'
        ? { columns: [], keys: [], foreignKeys: [] }
        : { ...sample(db), foreignKeys: [] }
    },
    'mysql',
    ['main', 'other', 'empty'],
  )
  const click = (s: string) => button(page, s).click({ timeout: 4000 })
  await openFromTree(page, 'main')
  await expect(page.getByText('未找到可见外键，可添加虚拟关系')).toBeVisible()
  await click('选表和搜索')
  await click('清空')
  await page.getByLabel('显示 main.orders').check()
  await click('选表和搜索')
  await click('表 main.orders')
  await page.getByTitle('编辑本机注释').click()
  await page.getByLabel('本机注释', { exact: true }).fill('主库备注')
  await click('保存注释')
  await click('保存视图')
  await openFromTree(page, 'other')
  await expect(button(page, '表 other.orders')).toBeVisible()
  await expect(page.locator('.er:visible')).not.toContainText('主库备注')
  await openFromTree(page, 'empty')
  await expect(page.getByText('当前范围没有可读表')).toBeVisible()
  await erTab(page, 'main').click()
  await page.reload()
  await expect(page.getByText('连接数据库后查看 ER 图').first()).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(page.getByLabel('ER 画布')).toHaveCount(0)
  await page.locator('.tree-row.root').click()
  await page.locator('.root .online').waitFor()
  await openFromTree(page, 'main')
  await expect(page.getByLabel('ER 画布').locator('.entity')).toHaveCount(1)
  await expect(page.getByLabel('ER 画布')).toContainText('主库备注')
  expect(await page.pageErrors()).toEqual([])
})

test('ER 标签与 SQL 并排，重复打开复用各自范围，专注模式和快捷键只影响当前页', async ({ page }) => {
  const calls: string[] = []
  await connectTestSession(page, (r) => {
    if (r.action === 'objects')
      return [
        ['orders', 'BASE TABLE'],
        ['customers', 'BASE TABLE'],
      ]
    if (r.action === 'erDiagram') {
      calls.push(r.action)
      return sample()
    }
    if (r.action === 'catalog' || r.action === 'joinKeys') return []
    throw Error(r.action)
  })
  await expect(page.getByRole('navigation').getByRole('button', { name: 'ER 图' })).toHaveCount(0)
  await page.getByRole('banner').getByText('新建查询').click()
  await page.locator('.query .cm-content').first().click()
  await page.keyboard.insertText('SELECT 73')
  await openFromTree(page, 'orders')
  const root = page.locator('#connections')
  const er = page.locator('.er:visible')
  await expect(root).toBeVisible()
  await expect(erTab(page, 'orders@main')).toHaveAttribute('aria-selected', 'true')
  await expect(er.locator('.entity')).toHaveCount(4)
  await button(page, '仅键列').click()
  await button(page, '专注模式').click()
  await expect(root).toBeHidden()
  await expect(page.getByLabel('ER 详情', { exact: true })).toBeHidden()
  await page.getByRole('tab').first().click()
  await expect(root).toBeVisible()
  await expect(page.locator('.query .cm-content').first()).toHaveText('SELECT 73')
  await erTab(page, 'orders@main').click()
  await expect(root).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(root).toBeVisible()
  await openFromTree(page, 'customers')
  await expect(er.locator('.entity')).toHaveCount(3)
  await expect(button(page, '全部字段')).toHaveAttribute('aria-pressed', 'true')
  await openFromTree(page, 'orders')
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(button(page, '仅键列')).toHaveAttribute('aria-pressed', 'true')
  const tree = page.locator('.tree')
  await tree.getByText('ER 图', { exact: true }).click()
  await tree.getByText('全库关系图', { exact: true }).click()
  await expect(er.locator('.entity')).toHaveCount(6)
  await openFromTree(page, 'main')
  await expect(page.getByRole('tab')).toHaveCount(4)
  expect(calls).toHaveLength(3)
  await page.keyboard.press('Control+f')
  await expect(page.getByLabel('搜索表、字段或备注')).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('F5')
  await expect.poll(() => calls.length).toBe(4)
  await erTab(page, 'main').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: '复制 SQL' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: '刷新 ER 图' }).click()
  await expect.poll(() => calls.length).toBe(5)
  await page.keyboard.press('Control+w')
  await expect(page.getByRole('tab')).toHaveCount(3)
  await expect(erTab(page, 'customers@main')).toHaveAttribute('aria-selected', 'true')
  expect(await page.pageErrors()).toEqual([])
})

test('从树拖表加入当前图，把多个业务图分别保存到库节点，重开和删除互不影响', async ({ page }) => {
  await connectTestSession(page, (r) => {
    if (r.action === 'objects')
      return [
        ['orders', 'BASE TABLE'],
        ['audit_log', 'BASE TABLE'],
      ]
    if (r.action === 'erDiagram') return sample()
    throw Error(r.action)
  })
  const tree = page.locator('.tree')
  const click = (s: string) => button(page, s).click({ timeout: 3000 })
  const er = page.locator('.er:visible')
  await openFromTree(page, 'orders')
  await expect(er.locator('.entity')).toHaveCount(4)
  await tree
    .getByText('audit_log', { exact: true })
    .dragTo(er.getByLabel('ER 画布'), { targetPosition: { x: 100, y: 50 } })
  await expect(er.locator('.entity')).toHaveCount(5)
  await expect(er.getByRole('button', { name: '表 main.audit_log' })).toBeVisible()
  await tree.getByText('ER 图', { exact: true }).click()
  await expect(tree.getByText('全库关系图')).toBeVisible()
  async function saveAs(name: string) {
    await click('另存为 ER 图')
    await page.getByLabel('ER 图名称').fill(name)
    await click('保存并打开')
    await expect(tree.getByText(name, { exact: true })).toBeVisible()
    await expect(erTab(page, name + '@main')).toHaveAttribute('aria-selected', 'true')
    await expect(er.locator('.entity')).toHaveCount(5)
  }
  await saveAs('订单日志')
  await click('仅表名')
  await saveAs('订单概览')
  await expect(er.locator('.column')).toHaveCount(0)
  await erTab(page, '订单日志@main').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '关闭标签页', exact: true }).click()
  await expect(erTab(page, '订单日志@main')).toHaveCount(0)
  await expect(erTab(page, '订单概览@main')).toHaveAttribute('aria-selected', 'true')
  await tree.getByText('订单日志', { exact: true }).click()
  await expect(button(page, '全部字段')).toHaveAttribute('aria-pressed', 'true')
  await expect(er.locator('.entity')).toHaveCount(5)
  await tree.getByText('订单日志', { exact: true }).click({ button: 'right' })
  await click('删除本机 ER 图')
  await click('删除')
  await expect(tree.getByText('订单日志', { exact: true })).toHaveCount(0)
  await expect(erTab(page, '订单日志@main')).toHaveCount(0)
  await expect(tree.getByText('订单概览', { exact: true })).toBeVisible()
  await expect(erTab(page, '订单概览@main')).toHaveAttribute('aria-selected', 'true')
  expect(await page.pageErrors()).toEqual([])
})

test('对象树跨库拖表不写入当前图，关闭后台 ER 标签不影响查询和其余连接目标', async ({ page }) => {
  await connectTestSession(
    page,
    (r, db) => {
      if (r.action === 'objects') return [[db === 'main' ? 'orders' : 'external_orders', 'BASE TABLE']]
      if (r.action === 'erDiagram') return sample(db)
      if (r.action === 'catalog' || r.action === 'joinKeys') return []
      throw Error(r.action)
    },
    'mysql',
    ['main', 'reporting'],
  )
  const tree = page.locator('.tree')
  await tree.getByText('reporting', { exact: true }).click()
  await openFromTree(page, 'orders')
  const er = page.locator('.er:visible')
  await expect(er.locator('.entity')).toHaveCount(4)
  await tree.getByText('external_orders', { exact: true }).dragTo(er.getByLabel('ER 画布'))
  await expect(page.getByText('只能拖入当前连接和数据库中的表')).toBeVisible()
  await expect(er.locator('.entity')).toHaveCount(4)
  await openFromTree(page, 'reporting')
  await expect(er.locator('.entity')).toHaveCount(6)
  await erTab(page, 'orders@main').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '新建查询' }).click()
  await expect(page.getByRole('tab').last()).toContainText('@main')
  await page.locator('.query .cm-content').first().click()
  await page.keyboard.insertText('SELECT 12')
  await erTab(page, 'orders@main').click({ button: 'middle' })
  await expect(page.getByRole('tab')).toHaveCount(2)
  await expect(page.locator('.query:visible .cm-content').first()).toHaveText('SELECT 12')
  await erTab(page, 'reporting').click()
  await expect(button(page, '表 reporting.orders')).toBeVisible()
  expect(await page.pageErrors()).toEqual([])
})

test('重载 ER 工作区时，活动标签滚动到可见位置且连接栏得到实际宽度', async ({ page }) => {
  // Restore without a server or canvas. The production build loads the ER styles asynchronously.
  await page.addInitScript(() => {
    const profile = { id: 'saved', name: '本机', kind: 'mysql', database: 'main' }
    const tabs = Array.from({ length: 6 }, (_, i) => ({
      key: 'er-' + i,
      type: 'er',
      id: profile.id,
      db: 'database_' + i,
      title: 'ER 图',
      sql: '',
    }))
    localStorage.setItem('helios.profiles', JSON.stringify([profile]))
    localStorage.setItem('helios.workspace', JSON.stringify({ tabs, current: tabs.at(-1)!.key }))
  })
  await page.setViewportSize({ width: 880, height: 560 })
  await page.goto('/')
  const offline = page.locator('.er:visible').getByText('连接数据库后查看 ER 图')
  await expect(offline).toBeVisible()
  await page.reload()
  await expect(offline).toBeVisible()
  const current = page.getByRole('tab', { selected: true })
  await expect(current).toContainText('database_5')
  await expect(current.getByTitle('关闭标签')).toBeInViewport({ ratio: 1 })
  const panel = page.locator('#connections')
  const width = Math.round((await panel.boundingBox())!.width)
  expect(width).toBeGreaterThan(0)
  await expect(panel.getByRole('separator')).toHaveAttribute('aria-valuenow', String(width))
  expect(await page.pageErrors()).toEqual([])
})
