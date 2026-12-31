import { quoted } from './connections'
import type { Account, Kind } from './types'

// The object list and direct grants come from the same catalog read. The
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

type Grant = [grantee: string, action: Action, grantable: string]
type Role = [grantee: string, role: string, active: string]
export type AccessSources = {
  global?: Grant[]
  database?: Grant[]
  roles?: Role[]
  warning?: string | null
}
type Source = { scope: 'global' | 'database' | 'table'; role?: string }
export type Right = { direct: boolean; grantable: boolean; via: Source[] }
type Rights = Map<string, Right>

function addGrant(rights: Rights, op: string, grantable: boolean, via?: Source) {
  const current = rights.get(op)
  rights.set(op, {
    direct: !via || !!current?.direct,
    grantable: grantable || !!current?.grantable,
    via: [...(current?.via ?? []), ...(via ? [via] : [])],
  })
}

// Only the first edge must be enabled on login. An active role also includes
// grants from all its nested roles, even when reached via multiple paths.
function roleMembers(edges: Role[]) {
  const assigned = new Map<string, string[]>()
  const enabled = new Map<string, string[]>()
  for (const [user, role, active] of edges) {
    if (!assigned.has(user)) assigned.set(user, [])
    assigned.get(user)!.push(role)
    if (active !== 'YES') continue
    if (!enabled.has(user)) enabled.set(user, [])
    enabled.get(user)!.push(role)
  }
  const members = new Map<string, string[]>()
  for (const [user, pending] of enabled) {
    const seen = new Set([user])
    while (pending.length) {
      const role = pending.pop()!
      if (seen.has(role)) continue
      seen.add(role)
      if (!members.has(role)) members.set(role, [])
      members.get(role)!.push(user)
      pending.push(...(assigned.get(role) ?? []))
    }
  }
  return members
}

export function permissionIndex(rows: AccessRow[], pg: boolean, sources?: AccessSources) {
  const objects = new Map<string, Relation>()
  const subject = ([name, host]: Account) => (pg ? name : "'" + name + "'@'" + host + "'")
  const members = roleMembers(sources?.roles ?? [])
  const grants = new Map<string, { tables: Map<string, Rights>; broad: Rights }>()
  function record(grantee: string, op: string, grantable: string, scope: Source['scope'], table?: string) {
    function add(user: string, via?: Source) {
      if (!grants.has(user)) grants.set(user, { tables: new Map(), broad: new Map() })
      const { tables, broad } = grants.get(user)!
      if (table === undefined) return addGrant(broad, op, grantable === 'YES', via)
      if (!tables.has(table)) tables.set(table, new Map())
      addGrant(tables.get(table)!, op, grantable === 'YES', via)
    }
    add(grantee, scope === 'table' ? undefined : { scope })
    for (const user of members.get(grantee) ?? []) {
      add(user, { scope, role: grantee })
    }
  }
  for (const [name, type, grantee, op, grantable] of rows) {
    if (!objects.has(name)) objects.set(name, { name, type })
    if (grantee !== null && op) record(grantee, op, grantable ?? 'NO', 'table', name)
  }
  for (const grant of sources?.global ?? []) record(...grant, 'global')
  for (const grant of sources?.database ?? []) record(...grant, 'database')

  // Count broad grants once per relation type, without materializing every
  // user × object pair. Overlapping table grants never inflate either count.
  const totals = new Map<string, number>()
  for (const { type } of objects.values()) totals.set(type, (totals.get(type) ?? 0) + 1)
  const perUser = new Map<string, number>()
  const perType = new Map<string, number>()
  const perObject = new Map<string, number>()
  const byType = new Map<string, Map<string, Rights>>()
  for (const [user, { tables, broad }] of grants) {
    let count = 0
    const coverage = new Map<string, Rights>()
    if (broad.size) {
      for (const [type, total] of totals) {
        const rights = new Map([...broad].filter(([op]) => supported(type, op as Action)))
        if (!rights.size) continue
        coverage.set(type, rights)
        perType.set(type, (perType.get(type) ?? 0) + 1)
        count += total
      }
      byType.set(user, coverage)
    }
    for (const name of tables.keys()) {
      if (coverage.has(objects.get(name)!.type)) continue
      perObject.set(name, (perObject.get(name) ?? 0) + 1)
      count++
    }
    perUser.set(user, count)
  }
  function rights(account: Account, name: string) {
    const user = subject(account)
    const table = grants.get(user)?.tables.get(name)
    const broad = byType.get(user)?.get(objects.get(name)!.type)
    if (!table || !broad) return table ?? broad
    const combined = new Map(table)
    for (const [op, right] of broad) {
      for (const via of right.via) addGrant(combined, op, right.grantable, via)
    }
    return combined
  }
  return {
    objects: [...objects.values()],
    rights,
    accountCount: (user: Account) => perUser.get(subject(user)) ?? 0,
    objectCount: (name: string) => (perObject.get(name) ?? 0) + (perType.get(objects.get(name)!.type) ?? 0),
  }
}
export type PermissionIndex = ReturnType<typeof permissionIndex>
export type AccessChange = { sql: string; schema?: string; created?: Account }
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

// A batch may have applied only its first statements. Reconcile against
// table grants alone, even when an inherited permission has the same name.
export function pendingEdits(edits: Edits, index: PermissionIndex): Edits {
  const visible = new Set(index.objects.map(({ name }) => name))
  const pending: Edits = new Map()
  for (const [key, edit] of edits) {
    const { user, object, changes } = edit
    if (!visible.has(object)) {
      pending.set(key, edit)
      continue
    }
    const rights = index.rights(user, object)
    const remaining = new Map([...changes].filter(([op, grant]) => !!rights?.get(op)?.direct !== grant))
    if (remaining.size) pending.set(key, { user, object, changes: remaining })
  }
  return pending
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
