import type { Page } from '@playwright/test'
import type { Request } from '../src/types'
import { connectTestSession } from './session'

export const traceSql = `WITH sales AS (
  SELECT customer_id, SUM(amount) AS total
  FROM paid_orders GROUP BY customer_id
)
SELECT c.city, SUM(s.total) AS revenue
FROM sales s JOIN customers c ON c.id = s.customer_id
GROUP BY c.city`

function catalog(request: Request) {
  if (request.action === 'objects')
    return [
      ['orders', 'BASE TABLE'],
      ['customers', 'BASE TABLE'],
      ['paid_orders', 'VIEW'],
    ]
  if (!('table' in request)) throw Error(request.action)
  const { name, schema } = request.table
  const view = name === 'paid_orders'
  if (request.action === 'viewDefinition' && view) return 'SELECT * FROM orders WHERE status = 1'
  if (request.action === 'viewConsumers') return name === 'orders' ? [{ schema, name: 'paid_orders' }] : []
  if (request.action !== 'lineageMetadata') throw Error(request.action)
  const id = { name: 'id', ty: 'integer', pk: true }
  return {
    kind: view ? 'view' : 'table',
    comment: name === 'orders' ? '订单明细' : '',
    dependencies: view ? [{ schema, name: 'orders' }] : [],
    columns:
      name === 'customers'
        ? [id, { name: 'city', ty: 'text' }]
        : [
            { ...id, comment: '订单编号' },
            { name: 'customer_id', ty: 'integer', comment: '客户编号' },
            { name: 'product_id', ty: 'integer' },
            { name: 'quantity', ty: 'integer' },
            { name: 'amount', ty: 'numeric', comment: '订单金额' },
            { name: 'status', ty: 'integer' },
            { name: 'created_at', ty: 'timestamp' },
            { name: 'note', ty: 'text' },
          ],
  }
}
export async function openLineage(page: Page, sql = traceSql, connected = false) {
  if (connected) await connectTestSession(page, catalog)
  else await page.goto('/')
  await page.getByRole('button', { name: '血缘分析', exact: true }).click()
  if (!sql) return
  await page.getByLabel('血缘 SQL').click()
  await page.keyboard.insertText(sql)
  await page.getByRole('button', { name: '静态分析' }).click()
  await page.getByLabel('血缘画布').waitFor()
}
