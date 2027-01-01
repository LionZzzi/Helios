import type { Column, Table } from '../types'

export type LineageDialect = 'mysql' | 'postgres'
export type FieldSource = { nodeId: string; column: string; evidence?: string[]; unverified?: boolean }
export type SqlRange = { from: number; to: number; line: number }
export type Condition = FieldSource & {
  role: 'WHERE' | 'JOIN' | 'GROUP BY' | 'HAVING' | 'ORDER BY' | 'WINDOW' | 'CASE' | 'DISTINCT' | '间接'
  range?: SqlRange
}
export type StatementInfo = { index: number; line: number; operation: string; issue?: string }
export type LineageField = {
  name: string
  expression: string
  sources: FieldSource[]
  direct?: boolean
  countsRows?: boolean
  transformation?: '直传' | '改名' | '聚合' | '计算' | '行数统计' | '合并' | '保留原值'
  ranges?: SqlRange[]
  references?: SqlRange[]
  conditions?: Condition[]
  unresolved?: string[]
  issue?: string
}
export type LineageNode = {
  id: string
  kind: 'table' | 'view' | 'procedure' | 'cte' | 'subquery' | 'result' | 'dataset' | 'job'
  run?: { id: string; time: string }
  name: string
  schema?: string
  database?: string
  fields: LineageField[]
  statement?: number
  write?: 'INSERT' | 'UPDATE' | 'DELETE' | 'CREATE' | 'TRUNCATE'
  clearsRows?: boolean
  writeColumns?: string[]
  criteria?: string[]
  version?: string
  conditions?: Condition[]
  fromView?: boolean
  inputIds?: string[]
  usingColumns?: string[]
  positional?: { dialect: LineageDialect; columns?: string[]; values: LineageField[]; previous?: string }
}
export type LineageEdge = { from: string; to: string }
export type LineageResult = {
  nodes: LineageNode[]
  edges: LineageEdge[]
  warnings: string[]
  statements?: StatementInfo[]
}

export type LineageMetadata = {
  kind: 'table' | 'view'
  comment?: string
  columns: Column[]
  dependencies: Table[]
  warning?: string
}
export type DiagramNode = LineageNode & {
  origin?: 'database'
  materialized?: boolean
  metadata?: LineageMetadata
  issue?: string
  catalogSchema?: string
  incompleteDownstream?: boolean
}
export type DiagramEdge = LineageEdge & { origin?: 'database'; via?: string[]; evidence?: string[] }
export const labelModes = { name: '名称', comment: '备注', both: '名称+备注' } as const
export type LabelMode = keyof typeof labelModes
export const objectName = (node: LineageNode) =>
  [node.database, node.schema, node.name].filter(Boolean).join('.') +
  (node.version ? ' · ' + node.version : '')
