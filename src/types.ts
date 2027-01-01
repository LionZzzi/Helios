import type { Filter } from './gridFilter'

export type Kind = 'mysql' | 'postgres'
export type QueryParameter = {
  name: string
  positions: number[]
  kind: 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'timestamp'
  value: string | null
}
export type Jump = { host: string; port: number; user: string; key: string }
export type ServerInfo = { version: string; database: string | null }
export type Catalog = [string, string, string, string | null, string | null, string?][]
export type JoinKey = [
  schema: string,
  table: string,
  constraint: string,
  column: string,
  targetSchema: string,
  targetTable: string,
  targetColumn: string,
]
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
  objectPins?: string[]
  hideUsers?: boolean
  simpleTree?: boolean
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
export type Account = [name: string, host: string, attributes: string]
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
export type QueryGrid = Grid & {
  loadedRows?: number
  resultId?: string
  hasMore?: boolean
  canCount?: boolean
}
export type Row = Record<string, Cell>
export type Change =
  | { kind: 'insert'; values: Row }
  | { kind: 'update'; before: Row; values: Row }
  | { kind: 'delete'; before: Row }
export type Page = {
  action: 'page'
  table: Table
  page: number
  size: number
  sort: string
  desc: boolean
  filter: Filter | null
}
export type RelationGroup = 'tables' | 'views' | 'materialized'
export type MetadataGroup =
  | 'procedures'
  | 'functions'
  | 'aggregates'
  | 'sequences'
  | 'types'
  | 'events'
  | 'extensions'
  | 'eventTriggers'
  | 'indexes'
  | 'foreignKeys'
  | 'constraints'
  | 'triggers'
  | 'partitions'
export type Request =
  | { action: 'databases' | 'schemas' }
  | { action: 'objects'; schema: string; group: RelationGroup; offset: number }
  | { action: 'accounts' }
  | { action: 'accessMatrix'; schema: string }
  | { action: 'accessSources'; schema: string }
  | { action: 'grants'; name: string; host: string }
  | { action: 'findObjects'; term: string; offset: number }
  | { action: 'browse'; group: MetadataGroup; schema: string; parent: string; offset: number }
  | { action: 'objectSource'; group: MetadataGroup; schema: string; name: string; identity?: string }
  | { action: 'columns'; table: Table; structure?: boolean }
  | { action: 'viewDefinition' | 'viewConsumers'; table: Table }
  | { action: 'lineageMetadata'; table: Table }
  | { action: 'catalog'; schema: string }
  | { action: 'joinKeys'; schema: string }
  | { action: 'erDiagram' }
  | { action: 'ddl'; table: Table }
  | { action: 'fetchNext' | 'readRows'; resultId: string; offset: number; size: number }
  | { action: 'countRows'; resultId: string; task: string }
  | { action: 'closeResult'; resultId: string }
  | { action: 'transaction'; token: string; op: 'begin' | 'commit' | 'rollback'; schema?: string }
  | { action: 'commit'; table: Table; changes: Change[]; production?: boolean }
  | {
      action: 'query'
      batchSize?: number
      parameters?: QueryParameter[]
      sql: string
      confirmed: boolean
      analyze?: boolean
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
  type: 'query' | 'table' | 'structure' | 'access' | 'er' | 'settings'
  erName?: string
  erFocus?: boolean
  table?: Table
  schema?: string
  sql: string
  dirty: boolean
  confirmClose?: boolean
  busy: boolean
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
