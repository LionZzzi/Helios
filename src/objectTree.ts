import { reactive } from 'vue'
import { message, run } from './api'
import { w } from './work'
import { namedDiagrams } from './er/storage'
import type { Column, MetadataGroup, Profile, RelationGroup, Snippet } from './types'

export const pageSize = 200
export type Group = RelationGroup | MetadataGroup | 'columns' | 'queries'
export const labels: Record<Group, string> = {
  tables: '表',
  views: '视图',
  materialized: '物化视图',
  columns: '字段',
  queries: '查询',
  procedures: '存储过程',
  functions: '函数',
  aggregates: '聚合函数',
  sequences: '序列',
  types: '类型',
  triggers: '触发器',
  events: '事件',
  extensions: '扩展',
  eventTriggers: '事件触发器',
  indexes: '索引',
  foreignKeys: '外键',
  constraints: '约束',
  partitions: '分区',
}
export type Node = {
  label: string
  kind:
    | 'database'
    | 'diagrams'
    | 'diagram'
    | 'schema'
    | 'group'
    | 'table'
    | 'view'
    | 'materializedView'
    | 'field'
    | 'object'
    | 'users'
    | 'snippet'
  db: string
  schema: string
  group?: Group
  name?: string
  identity?: string
  parent?: string
  parentKind?: 'table' | 'view' | 'materializedView'
  system?: boolean
  snippet?: Snippet
  column?: Column
  pk?: boolean
  ty?: string
  comment?: string
  detail?: string
  children?: Node[]
  expanded?: boolean
  loading?: boolean
  more?: boolean
  error?: string
}
export type MetaRow = [string, string?, string?, string?]
export const isRelation = (n: Node) =>
  n.kind === 'table' || n.kind === 'view' || n.kind === 'materializedView'
export const expandable = (n: Node) =>
  isRelation(n) ||
  n.kind === 'database' ||
  n.kind === 'schema' ||
  n.kind === 'group' ||
  n.kind === 'diagrams'
export const canPin = (n: Node) => !['users', 'field', 'group', 'diagram', 'diagrams'].includes(n.kind)
export const nodeId = (n: Node) =>
  JSON.stringify([n.db, n.schema, n.kind, n.group, n.parent, n.label, n.snippet?.key])
export function pinned(p: Profile, n: Node) {
  return !!p.objectPins?.includes(nodeId(n))
}
export function togglePin(p: Profile, n: Node) {
  const id = nodeId(n)
  const pins = (p.objectPins ??= [])
  if (pins.includes(id)) pins.splice(pins.indexOf(id), 1)
  else pins.unshift(id)
}
export function ordered(p: Profile, nodes: Node[]) {
  if (!p.objectPins?.length) return nodes
  const first: Node[] = [],
    rest: Node[] = []
  for (const n of nodes) (pinned(p, n) ? first : rest).push(n)
  return first.concat(rest)
}

function groups(n: Node, names: Group[]): Node[] {
  return names.map((group) => ({
    kind: 'group',
    group,
    label: labels[group],
    db: n.db,
    schema: n.schema,
    parent: isRelation(n) ? n.label : undefined,
    parentKind:
      n.kind === 'table' || n.kind === 'view' || n.kind === 'materializedView' ? n.kind : undefined,
  }))
}
export function inlineGroup(p: Profile, n: Node) {
  return (
    !!p.simpleTree &&
    n.kind === 'group' &&
    !n.parent &&
    !!n.group &&
    !['queries', 'extensions', 'eventTriggers'].includes(n.group)
  )
}
export function scopeGroups(pg: boolean): Group[] {
  return pg
    ? ['tables', 'views', 'materialized', 'procedures', 'functions', 'aggregates', 'sequences', 'types']
    : ['tables', 'views', 'procedures', 'functions', 'triggers', 'events', 'queries']
}
export type TableDetail = 'indexes' | 'foreignKeys' | 'constraints' | 'triggers' | 'partitions'
export function tableGroups(table: boolean): ('columns' | TableDetail)[] {
  const items: ('columns' | TableDetail)[] = ['columns']
  if (table) {
    items.push('indexes', 'foreignKeys', 'constraints', 'triggers', 'partitions')
  }
  return items
}
export function relationKind(type: string): Node['kind'] {
  if (type === 'MATERIALIZED VIEW') return 'materializedView'
  return type === 'VIEW' || type === 'SYSTEM VIEW' ? 'view' : 'table'
}
export function objectNode(
  db: string,
  schema: string,
  group: MetadataGroup,
  [name, ty, detail, identity]: MetaRow,
  parent?: string,
): Node {
  const signature = ['functions', 'procedures', 'aggregates'].includes(group) && identity
  return {
    kind: 'object',
    group,
    db,
    schema,
    name,
    parent,
    identity,
    label: signature ? name + '(' + (ty || '') + ')' : name,
    ty: signature ? '' : ty,
    detail,
  }
}
export function savedQueries(p: Profile, db: string): Node[] {
  return w.library
    .filter((s) => s.id === p.id && s.db === db)
    .map((snippet) => ({
      db,
      schema: snippet.schema || '',
      kind: 'snippet',
      snippet,
      label: snippet.title + '.sql',
    }))
}

export async function listGroup(p: Profile, n: Node, offset = 0): Promise<Node[]> {
  const { group, db, schema, parent } = n
  if (!group) return []
  if (group === 'queries') return savedQueries(p, db)
  if (group === 'columns') {
    const cols = await run<Column[]>(p.id, db, { action: 'columns', table: { schema, name: parent! } })
    return cols.map((c) => ({
      kind: 'field',
      db,
      schema,
      parent,
      pk: c.pk,
      column: c,
      label: c.name,
      ty: c.ty,
      comment: c.comment,
    }))
  }
  if (group === 'tables' || group === 'views' || group === 'materialized') {
    const rows = await run<string[][]>(p.id, db, { action: 'objects', schema, group, offset })
    const kind = { tables: 'table', views: 'view', materialized: 'materializedView' }[group]
    return rows
      .filter((r) => relationKind(r[1]) === kind)
      .map(([label, type, comment]) => ({
        kind: relationKind(type),
        system: type === 'SYSTEM VIEW',
        db,
        schema,
        label,
        comment,
      }))
  }
  const rows = await run<MetaRow[]>(p.id, db, {
    action: 'browse',
    group,
    schema,
    parent: parent || '',
    offset,
  })
  return rows.map((row) =>
    group === 'partitions' && p.kind === 'postgres'
      ? { kind: 'table', db, schema: row[1] || schema, label: row[0], comment: row[2], group }
      : objectNode(db, schema, group, row, parent),
  )
}

export function diagramNodes(p: Profile, db: string): Node[] {
  return [
    { kind: 'diagram', db, schema: '', label: '全库关系图' },
    ...namedDiagrams(p, db).map((name): Node => ({ kind: 'diagram', db, schema: '', label: name, name })),
  ]
}
async function children(p: Profile, n: Node, offset: number): Promise<Node[]> {
  const pg = p.kind === 'postgres'
  if (n.kind === 'diagrams') return diagramNodes(p, n.db)
  const diagrams: Node = { kind: 'diagrams', label: 'ER 图', db: n.db, schema: '' }
  if (n.kind === 'database' && pg) {
    const schemas = await run<string[][]>(p.id, n.db, { action: 'schemas' })
    return [
      ...schemas.map(([label]): Node => ({ kind: 'schema', label, db: n.db, schema: label })),
      ...groups(n, ['extensions', 'eventTriggers', 'queries']),
      diagrams,
    ]
  }
  if (n.kind === 'database') return [...groups(n, scopeGroups(pg)), diagrams]
  if (n.kind === 'schema') return groups(n, scopeGroups(pg))
  if (isRelation(n)) {
    return groups(n, tableGroups(n.kind === 'table'))
  }
  return listGroup(p, n, offset)
}

// Keep the previous expansion path while replacing results. Failed groups can
// retry independently and a late result belongs only to its original node.
const pending = new WeakMap<Node, Promise<void>>()
async function load(p: Profile, n: Node, append: boolean, previous?: Node) {
  n.loading = true
  n.error = ''
  try {
    const before = append ? n.children || [] : []
    const rows = await children(p, n, before.length)
    const paged = n.kind === 'group' && n.group !== 'columns' && n.group !== 'queries'
    n.more = paged && rows.length > pageSize
    n.children = before.concat(n.more ? rows.slice(0, pageSize) : rows)
    if (append) return
    while (n.more && previous?.children && n.children.length < previous.children.length) {
      const next = await children(p, n, n.children.length)
      n.more = next.length > pageSize
      n.children.push(...next.slice(0, pageSize))
    }
    const old = new Map(previous?.children?.map((c) => [nodeId(c), c]))
    for (const child of n.children) {
      const prior = old.get(nodeId(child))
      const auto =
        child.group === 'tables' ||
        child.group === 'columns' ||
        (child.kind === 'schema' && child.schema === p.schema)
      if (inlineGroup(p, child) || (prior?.expanded ?? auto)) await openNode(p, child, prior)
    }
  } catch (e) {
    n.error = message(e)
  } finally {
    n.loading = false
  }
}
export function openNode(p: Profile, n: Node, previous?: Node, append = false): Promise<void> {
  const inFlight = pending.get(n)
  if (inFlight) return inFlight
  n.expanded = true
  if (!append && !previous && n.children && !n.error) return Promise.resolve()
  const task = load(p, n, append, previous).finally(() => pending.delete(n))
  pending.set(n, task)
  return task
}
export function expand(p: Profile, n: Node) {
  if (!expandable(n) || n.loading) return
  if (n.expanded) n.expanded = false
  else return openNode(p, n)
}
export function makeRoots(p: Profile): Node[] {
  const roots: Node[] = (w.databases[p.id] || []).map((db) => ({
    kind: 'database',
    db,
    label: db,
    schema: p.kind === 'mysql' ? db : '',
  }))
  if (!p.hideUsers) roots.push({ kind: 'users', db: '', schema: '', label: '用户与权限' })
  return reactive(roots)
}
