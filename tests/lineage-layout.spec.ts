import { expect, test, type Page } from '@playwright/test'
import { analyze } from '../src/lineage/analyze'
import { fieldGraph } from '../src/lineage/fields'
import { layoutGraph, nodeWidth, fieldCenter } from '../src/lineage/layout'
import { connectTestSession } from './session'

function sales() {
  const { nodes, edges } = analyze(
    [
      'CREATE VIEW paid_orders AS SELECT o.id AS order_id, DATE(o.paid_at) AS sale_day, SUM(i.qty*i.unit_price) AS gross_amount FROM orders o JOIN order_items i ON o.id=i.order_id WHERE o.status=1 GROUP BY o.id, DATE(o.paid_at)',
      'CREATE VIEW order_refunds AS SELECT order_id, SUM(amount) AS refund_amount FROM refunds WHERE status=1 GROUP BY order_id',
      'CREATE VIEW daily_sales AS SELECT p.sale_day,SUM(p.gross_amount) AS gross_sales,SUM(r.refund_amount) AS refunds,SUM(p.gross_amount-COALESCE(r.refund_amount,0)) AS net_revenue FROM paid_orders p LEFT JOIN order_refunds r ON p.order_id=r.order_id GROUP BY p.sale_day',
    ].join(';\n'),
    'mysql',
  )
  return { nodes, edges, fields: fieldGraph(nodes) }
}

test('数据库图谱把多来源指标排在两路来源之间，原始列序和关系保持不变', () => {
  const { nodes, edges, fields } = sales()
  const output = nodes.find((n) => n.name === 'daily_sales')!
  const before = fields.rows.get(output.id)!.map((r) => r.name)
  const graph = layoutGraph(nodes, edges, fields, undefined, undefined, false, true)
  const rows = graph.nodes.find((v) => v.node === output)!.rows!
  expect(rows.map((r) => r.name)).toEqual(['sale_day', 'gross_sales', 'net_revenue', 'refunds'])
  expect(fields.rows.get(output.id)!.map((r) => r.name)).toEqual(before)
  expect(graph.paths).toHaveLength(11)
  for (const { edge, d } of graph.paths) {
    const target = graph.nodes.find((v) => v.node.id === edge.to)!
    const index = target.rows!.indexOf(edge.target!)
    expect(d.endsWith(' ' + (target.y + fieldCenter(index)))).toBe(true)
    expect(graph.positions.get(edge.target!)).toBe(index)
  }
  const original = layoutGraph(nodes, edges, fields, undefined, undefined, false, false)
  expect(original.nodes.find((v) => v.node === output)!.rows!.map((r) => r.name)).toEqual(before)
})

test('多个独立支路按来源对齐，跨层连接与回环绕过节点', async ({ page }) => {
  const nodes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({
    id,
    name: id,
    kind: 'table' as const,
    fields: [],
  }))
  const edges = [
    { from: 'a', to: 'd' },
    { from: 'b', to: 'd' },
    { from: 'c', to: 'e' },
    { from: 'd', to: 'f' },
    { from: 'e', to: 'f' },
  ]
  const graph = layoutGraph(nodes, edges)
  const y = (id: string) => graph.nodes.find((n) => n.node.id === id)!.y
  expect(Math.abs(y('c') - y('e'))).toBeLessThan(35)
  for (const vertical of [true, false]) {
    const g = layoutGraph(
      nodes,
      [...edges, { from: 'b', to: 'f' }, { from: 'f', to: 'b' }],
      undefined,
      undefined,
      undefined,
      vertical,
    )
    expect(g.paths).toHaveLength(edges.length + 2)
    expect((await geometry(page, g)).every((item) => !item.inside)).toBe(true)
    for (const v of g.nodes) {
      expect(v.x).toBeGreaterThanOrEqual(0)
      expect(v.x + nodeWidth).toBeLessThanOrEqual(g.width)
      expect(v.y + v.height).toBeLessThanOrEqual(g.height)
    }
  }
})

async function geometry(page: Page, graph: ReturnType<typeof layoutGraph>) {
  const rects = graph.nodes.map(({ x, y, height }) => ({ x, y, height, width: nodeWidth }))
  return page.evaluate(
    ({ paths, rects }) =>
      paths.map((d) => {
        const wire = document.createElementNS('http://www.w3.org/2000/svg', 'path')
        wire.setAttribute('d', d)
        const length = wire.getTotalLength()
        let rail = 0,
          longest = 0,
          inside = false
        let previous = wire.getPointAtLength(0),
          run = 0
        for (let i = 1; i < length; i += 2) {
          const point = wire.getPointAtLength(i)
          if (
            rects.some(
              (r) =>
                point.x > r.x + 0.5 &&
                point.x < r.x + r.width - 0.5 &&
                point.y > r.y + 0.5 &&
                point.y < r.y + r.height - 0.5,
            )
          )
            inside = true
          run = Math.abs(point.y - previous.y) < 0.001 ? run + 1 : 0
          if (run > longest) {
            longest = run
            rail = point.y
          }
          previous = point
        }
        return { rail, inside }
      }),
    { paths: graph.paths.map((p) => p.d), rects },
  )
}
test('纵向多条字段线使用独立通道，短表和长表之间的线不穿过卡片', async ({ page }) => {
  const { nodes, edges, fields } = sales()
  const g = layoutGraph(nodes, edges, fields, undefined, undefined, true)
  const runs = await geometry(page, g)
  expect(runs.every((r) => !r.inside)).toBe(true)
  expect(new Set(runs.map((r) => r.rail)).size).toBe(g.paths.length)
})

test('密集的条件线共享通道，保留每个端点和所有取值路径', async ({ page }) => {
  const { nodes, edges } = sales()
  const fields = fieldGraph(nodes, true)
  for (const vertical of [false, true]) {
    const g = layoutGraph(nodes, edges, fields, undefined, undefined, vertical)
    expect(g.paths).toHaveLength(39)
    expect(new Set(g.paths.map(({ edge }) => edge))).toEqual(new Set(fields.links))
    const runs = await geometry(page, g)
    expect(runs.some((r) => r.inside)).toBe(false)
    if (vertical) {
      const rails = new Set(runs.filter((_, i) => g.paths[i].edge.role).map((r) => r.rail))
      expect(rails.size).toBe(3)
    }
  }
})

test('切换数据库图谱字段顺序保留选中项、作用域和连线，导出采用当前顺序', async ({ page }) => {
  let svg = ''
  await page.exposeFunction('saveTestFile', (text: string) => {
    svg = text
    return true
  })
  await connectTestSession(page, (r) => {
    if (r.action === 'objects') return r.group === 'views' ? [['settlement', 'VIEW']] : []
    if (r.action === 'browse') return []
    if (r.action === 'viewDefinition')
      return 'SELECT a.income, b.expense, a.income-b.expense AS net FROM incoming a JOIN outgoing b ON a.id=b.id'
    if (r.action !== 'lineageMetadata') throw Error(r.action)
    const name = r.table.name
    const view = name === 'settlement'
    const fields = view ? ['income', 'expense', 'net'] : [name === 'incoming' ? 'income' : 'expense', 'id']
    return {
      kind: view ? 'view' : 'table',
      columns: fields.map((name) => ({ name, ty: 'numeric' })),
      dependencies: view ? ['incoming', 'outgoing'].map((name) => ({ schema: 'main', name })) : [],
    }
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('血缘分析').click()
  await button('扫描').click()
  await button('全库血缘扫描').click()
  await button('main.settlement').click()
  await button('字段血缘').click()
  const canvas = page.getByLabel('血缘画布')
  const result = canvas.locator('.field-card').filter({ has: button('main.settlement') })
  const rows = result.locator('.field-row code')
  const net = button('字段 main.settlement.net')
  await expect(rows).toHaveText(['income', 'net', 'expense'])
  await net.click()
  await button('原始顺序').click()
  await expect(rows).toHaveText(['income', 'expense', 'net'])
  await expect(net).toHaveAttribute('aria-pressed', 'true')
  await expect(canvas.locator('.wire.adjacent')).toHaveCount(2)
  await button('减少交叉').click()
  await button('影响条件').click()
  await expect(rows).toHaveText(['income', 'net', 'expense'])
  await expect(canvas.locator('.wire.conditional')).toHaveCount(6)
  await button('血缘导入、导出与对比').click()
  await button('导出 SVG 图').click()
  await expect.poll(() => svg).toContain('main.settlement')
  const output = svg.slice(svg.indexOf('main.settlement'))
  expect(output.indexOf('<title>net</title>')).toBeGreaterThan(0)
  expect(output.indexOf('<title>expense</title>')).toBeGreaterThan(output.indexOf('<title>net</title>'))
  expect(svg).not.toContain('NaN')
  expect(svg).toContain('stroke-dasharray="2 4"')
  expect(await page.pageErrors()).toEqual([])
})
