import type { Column, Table } from '../types'

export type LineageDialect = 'mysql' | 'postgres'
export type FieldSource = { nodeId: string; column: string }
export type LineageField = {
  name: string
  expression: string
  sources: FieldSource[]
  direct?: boolean
  unresolved?: string[]
}
export type LineageNode = {
  id: string
  kind: 'table' | 'view' | 'cte' | 'subquery' | 'result'
  name: string
  schema?: string
  database?: string
  fields: LineageField[]
}
export type LineageEdge = { from: string; to: string }
export type LineageResult = {
  nodes: LineageNode[]
  edges: LineageEdge[]
  warnings: string[]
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
  metadata?: LineageMetadata
  issue?: string
}
export type DiagramEdge = LineageEdge & { origin?: 'database' }
export const labelModes = { name: '名称', comment: '备注', both: '名称+备注' } as const
export type LabelMode = keyof typeof labelModes
export const objectName = (node: LineageNode) =>
  [node.database, node.schema, node.name].filter(Boolean).join('.')
