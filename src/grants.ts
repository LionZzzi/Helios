import type { Account } from './types'

export function locked([, , attrs]: Account) {
  return attrs === '已锁定' || attrs.startsWith('不可登录')
}

// Only format known SHOW GRANTS forms. Drafts and copies never depend on parsing a grant.
type Grant = { scope: string; object: string; privileges: string[] }
const identifier = /(?:`(?:``|[^`])*`|[\w$]+|\*)/.source
const part = /(?:`(?:``|[^`])*`|'(?:''|[^'])*'|[\w.$%-]+)/.source
const principal = `${part}(?:@${part})?`
const mysqlGrant = new RegExp(
  `^GRANT ([A-Z0-9_ ,]+) ON (?:(FUNCTION|PROCEDURE|TABLE) )?(${identifier}\\.${identifier}) ` +
    `TO ${principal}( WITH GRANT OPTION)?;?$`,
  'i',
)
const mysqlRole = new RegExp(`^GRANT (${principal}) TO ${principal}( WITH ADMIN OPTION)?;?$`, 'i')

function mysqlRow(line: string): Grant | undefined {
  const role = mysqlRole.exec(line)
  if (role)
    return { scope: '所属角色', object: role[1], privileges: role[2] ? ['成员', 'ADMIN OPTION'] : ['成员'] }
  const match = mysqlGrant.exec(line)
  if (!match) return
  const [, list, type, object, grantable] = match
  let scope = '表或视图'
  if (type?.toUpperCase() === 'FUNCTION') scope = '函数'
  else if (type?.toUpperCase() === 'PROCEDURE') scope = '存储过程'
  else if (object === '*.*') scope = '全局'
  else if (object.endsWith('.*')) scope = '数据库'
  const privileges = list.split(/,\s*/)
  if (grantable) privileges.push('GRANT OPTION')
  return { scope, object, privileges }
}

function postgresRow(line: string): Grant | undefined {
  if (line.startsWith('成员 · '))
    return { scope: '所属角色', object: line.slice('成员 · '.length), privileges: ['成员'] }
  // Identifiers and function signatures can themselves contain the separator.
  const match = /^(数据库|模式|表或视图|序列|函数或过程) · (.+) · ([A-Z_ ]+)$/s.exec(line)
  if (match) return { scope: match[1], object: match[2], privileges: [match[3]] }
}

export function grantRows(lines: string[], pg: boolean): Grant[] {
  const rows: Grant[] = []
  const objects = new Map<string, Grant>()
  for (const line of lines) {
    const row = pg ? postgresRow(line) : mysqlRow(line)
    if (!row) {
      rows.push({ scope: '原文', object: line, privileges: [] })
      continue
    }
    // PostgreSQL returns one row per privilege. Keep MySQL grant options tied
    // to their own statement, even if two grants refer to the same object.
    if (pg) {
      const key = row.scope + ':' + row.object
      const existing = objects.get(key)
      if (existing) {
        if (!existing.privileges.includes(row.privileges[0])) existing.privileges.push(row.privileges[0])
        continue
      }
      objects.set(key, row)
    }
    rows.push(row)
  }
  return rows
}
