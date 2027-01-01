import type { Column, Kind } from '../types'

export const modes = {
  copy: '结构和数据',
  structure: '仅结构',
  append: '追加数据',
}
export type Mode = keyof typeof modes
export type Endpoint = { id: string; database: string; schema: string }
export type Route = { from: Endpoint; to: Endpoint }
export type Mapping = { name: string; target: string | null }
export type TransferPlan = {
  fields: (Mapping & { ty: string; pk: boolean; targetType: string })[]
  targets: Column[]
  readSql: string
  writeSql: string
  ddl: string
  errors: string[]
  warnings: string[]
  stamp: string
}
export type TransferTable = {
  source: string
  target: string
  mode: Mode
  columns?: Mapping[]
  stamp?: string
}
export type Item = TransferTable & { plan?: TransferPlan; error?: string; pending?: boolean }
export type Job = {
  id: string
  route: Route
  tables: TransferTable[]
  batchSize: number
  production: boolean
}
export const stages = {
  checking: '检查结构',
  creating: '正在建表',
  writing: '正在写入',
  done: '已完成',
  cancelled: '已停止',
  failed: '失败',
}
export type Progress = {
  index: number
  stage: keyof typeof stages
  read: number
  committed: number
  created: boolean
  error: string
}

export function specFor({ source, target, mode, columns, plan }: Item): TransferTable {
  return {
    source,
    target,
    mode,
    columns: columns?.map(({ name, target }) => ({ name, target })),
    stamp: plan?.stamp,
  }
}
export const nameKey = (kind: Kind, name: string) => (kind === 'mysql' ? name.toLowerCase() : name)

export function availableName(name: string, kind: Kind, existing: Set<string>) {
  const bytes = new TextEncoder()
  const fits = (s: string) => (kind === 'mysql' ? Array.from(s).length <= 64 : bytes.encode(s).length <= 63)
  if (fits(name) && !existing.has(nameKey(kind, name))) return name
  const stem = Array.from(name)
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '_copy' : '_copy' + n
    while (stem.length && !fits(stem.join('') + suffix)) stem.pop()
    const target = stem.join('') + suffix
    if (!existing.has(nameKey(kind, target))) return target
  }
}

export function checkNames(items: Item[], kind: Kind, existing: Set<string>, sameSchema: boolean) {
  const targets = new Set<string>()
  const sources = new Set(items.map((t) => nameKey(kind, t.source)))
  for (const item of items) {
    const key = nameKey(kind, item.target)
    if (!key.trim()) return '请为 ' + item.source + ' 指定目标表'
    if (sameSchema && sources.has(key)) return '不能写入本次传输的源表 ' + item.target
    if (targets.has(key)) return '目标表名重复 · ' + item.target
    if (item.mode === 'append' ? !existing.has(key) : existing.has(key))
      return item.mode === 'append' ? '请选择已有目标表' : item.target + ' 已存在，请改名或选择追加'
    targets.add(key)
  }
  return ''
}
