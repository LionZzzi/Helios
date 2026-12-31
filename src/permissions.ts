import { quoted } from './connections'
import type { Account, Kind } from './types'

// The object list and grant state come from the same catalog read. The
// display-only SHOW GRANTS parser is never used to decide what to revoke.
export type AccessRow = [string, string, string | null, string | null, string | null]
export type Relation = { name: string; type: string }
export const actions = {
  SELECT: '查询',
  INSERT: '插入',
  UPDATE: '更新',
  DELETE: '删除',
  REFERENCES: '引用',
  TRIGGER: '触发器',
  TRUNCATE: '清空表',
}
export type Action = keyof typeof actions
export const tableActions = Object.keys(actions) as Action[]
export const relationType = (type: string) =>
  type === 'BASE TABLE' ? '表' : type === 'MATERIALIZED VIEW' ? '物化视图' : '视图'

export function supported(type: string, op: Action) {
  if (type === 'BASE TABLE') return true
  if (type === 'MATERIALIZED VIEW' || type === 'SYSTEM VIEW') return op === 'SELECT'
  return ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(op)
}

export function principal(kind: Kind, name: string, host: string) {
  return quoted(kind, name) + (kind === 'mysql' ? '@' + quoted(kind, host) : '')
}

export function permissionIndex(rows: AccessRow[], pg: boolean) {
  const objects = new Map<string, Relation>()
  const grants = new Map<string, Map<string, Map<string, boolean>>>()
  const counts = new Map<string, number>()
  const subject = ([name, host]: Account) => (pg ? name : "'" + name + "'@'" + host + "'")
  for (const [name, type, grantee, op, grantable] of rows) {
    if (!objects.has(name)) objects.set(name, { name, type })
    if (grantee === null || !op) continue
    let tables = grants.get(grantee)
    if (!tables) {
      tables = new Map()
      grants.set(grantee, tables)
    }
    let rights = tables.get(name)
    if (!rights) {
      rights = new Map()
      tables.set(name, rights)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    rights.set(op, grantable === 'YES' || !!rights.get(op))
  }
  return {
    objects: [...objects.values()],
    rights: (user: Account, name: string) => grants.get(subject(user))?.get(name),
    accountCount: (user: Account) => grants.get(subject(user))?.size ?? 0,
    objectCount: (name: string) => counts.get(name) ?? 0,
  }
}
export type PermissionIndex = ReturnType<typeof permissionIndex>
export type Edit = { user: Account; object: string; changes: Map<Action, boolean> }
export type Edits = Map<string, Edit>
export const editKey = ([name, host]: Account, object: string) => JSON.stringify([name, host, object])

export function toggleRight(edits: Edits, user: Account, object: string, op: Action, granted: boolean) {
  const key = editKey(user, object)
  const row = edits.get(key) ?? { user, object, changes: new Map<Action, boolean>() }
  if (row.changes.has(op)) row.changes.delete(op)
  else row.changes.set(op, !granted)
  if (row.changes.size) edits.set(key, row)
  else edits.delete(key)
}

export function permissionPlan(edits: Iterable<Edit>, kind: Kind, scope: string) {
  const lines: string[] = []
  const users = new Set<string>()
  const objects = new Set<string>()
  let added = 0,
    removed = 0
  for (const { user, object, changes } of edits) {
    const target = principal(kind, user[0], user[1])
    users.add(target)
    objects.add(object)
    const path = (kind === 'postgres' ? 'TABLE ' : '') + quoted(kind, scope) + '.' + quoted(kind, object)
    const grant = tableActions.filter((op) => changes.get(op) === true)
    const revoke = tableActions.filter((op) => changes.get(op) === false)
    added += grant.length
    removed += revoke.length
    if (grant.length) lines.push('GRANT ' + grant.join(', ') + ' ON ' + path + ' TO ' + target + ';')
    if (revoke.length) lines.push('REVOKE ' + revoke.join(', ') + ' ON ' + path + ' FROM ' + target + ';')
  }
  return { added, removed, users: users.size, objects: objects.size, sql: lines.join('\n') }
}
