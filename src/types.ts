export type Kind = 'mysql' | 'postgres'
export type Jump = { host: string; port: number; user: string; key: string }
export type ServerInfo = { version: string; database: string | null }
export type Catalog = [string, string, string, string | null, string | null][]
export type Profile = {
  id: string
  name: string
  kind: Kind
  host: string
  port: number
  user: string
  database: string
  tls: boolean
  remember: boolean
  color: string
  note?: string
  group?: string
  pinned?: boolean
  schema?: string
  ca?: string
  cert?: string
  key?: string
  ssh?: Jump
  connectTimeout?: number
  queryTimeout?: number
  idleTimeout?: number
  idleDisconnect?: number
  readOnly?: boolean
  production?: boolean
  productionDatabases?: string[]
  visibleDatabases?: string[]
}
export type Table = { schema: string; name: string }
export type Cell = string | null
export type Column = {
  name: string
  ty: string
  comment?: string
  pk?: boolean
  generated?: boolean
  nullable?: boolean
  default?: Cell
}
export type Grid = {
  columns: Column[]
  rows: Cell[][]
  affected: number
  sql: string
  truncated: boolean
  reason: string
}
export type Row = Record<string, Cell>
export type Change =
  | { kind: 'insert'; values: Row }
  | { kind: 'update'; before: Row; values: Row }
  | { kind: 'delete'; before: Row }
export type Filter = { column: string; op: 'eq' | 'null' | 'contains'; value: string }
export type Page = {
  action: 'page'
  table: Table
  page: number
  size: number
  sort: string
  desc: boolean
  filter: Filter | null
}
export type Request =
  | { action: 'databases' | 'schemas' }
  | { action: 'objects'; schema: string }
  | { action: 'columns'; table: Table }
  | { action: 'viewDefinition' | 'viewConsumers'; table: Table }
  | { action: 'lineageMetadata'; table: Table }
  | { action: 'catalog'; schema: string }
  | { action: 'ddl'; table: Table }
  | { action: 'transaction'; token: string; op: 'begin' | 'commit' | 'rollback'; schema?: string }
  | { action: 'commit'; table: Table; changes: Change[]; production?: boolean }
  | {
      action: 'query'
      sql: string
      confirmed: boolean
      schema?: string
      task?: string
      production?: boolean
      transaction?: string
    }
  | Page
export type Tab = {
  key: string
  id: string
  db: string
  title: string
  type: 'query' | 'table'
  table?: Table
  schema?: string
  sql: string
  dirty: boolean
  busy: boolean
  initialRun?: boolean
  transaction?: string
  file?: boolean
  resultVersion?: number
  refresh: number
}
export type Snippet = {
  key: string
  title: string
  sql: string
  id: string
  db: string
  schema?: string
  openCount?: number
  lastOpened?: number
}
export type Log = Snippet & { date?: string; time: string; ms: number; error: string }
export const demoId = 'offline'
export const demoName = 'helios_shop'
export const examples = [
  {
    title: '近期订单',
    sql: `-- 最近的已付款订单
SELECT
  o.id, c.name AS customer, c.city,
  p.name AS product, o.quantity,
  o.amount, o.status, o.created_at
FROM orders AS o
JOIN customers AS c ON c.id = o.customer_id
JOIN products AS p ON p.id = o.product_id
WHERE o.status = '已付款'
ORDER BY o.created_at DESC
LIMIT 50;`,
  },
  {
    title: '按城市统计销售额',
    sql: `SELECT c.city, COUNT(*) AS orders, ROUND(SUM(o.amount), 2) AS revenue
FROM orders AS o
JOIN customers AS c ON c.id = o.customer_id
WHERE o.status = '已付款'
GROUP BY c.city
ORDER BY revenue DESC;`,
  },
  {
    title: '库存预警',
    sql: `SELECT id, name, category, stock
FROM products
WHERE stock < 50
ORDER BY stock ASC;`,
  },
]
