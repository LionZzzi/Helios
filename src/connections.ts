import type { Profile, Kind } from './types'

export const blankProfile = (id: string): Profile => ({
  id,
  name: '',
  kind: 'mysql',
  color: '',
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  database: '',
  remember: false,
  tls: false,
  connectTimeout: 10,
  queryTimeout: 90,
  idleTimeout: 600,
  idleDisconnect: 0,
  readOnly: false,
  production: false,
  group: '',
  note: '',
  schema: '',
  ca: '',
  cert: '',
  key: '',
})
export function normalize(p: Profile): Profile {
  return { ...blankProfile(p.id), ...p }
}
export const hasProduction = (p?: Profile) => !!(p?.production || p?.productionDatabases?.length)
export const isProduction = (p: Profile | undefined, db: string) =>
  !!(p?.production || p?.productionDatabases?.includes(db))
export const targetKey = (p: Profile) =>
  JSON.stringify([
    p.kind,
    p.host,
    p.port,
    p.user,
    p.tls,
    p.ssh && [p.ssh.host, p.ssh.port, p.ssh.user, p.ssh.key],
    p.ca || '',
    p.cert || '',
    p.key || '',
  ])
export function runtimeKey(p: Profile) {
  const n = normalize(p)
  return JSON.stringify([
    targetKey(n),
    n.database,
    n.remember,
    n.readOnly,
    n.production,
    n.productionDatabases ?? [],
    n.connectTimeout,
    n.queryTimeout,
    n.idleTimeout,
  ])
}
export function parseUrl(raw: string) {
  let url: URL
  try {
    url = new URL(raw.trim().replace(/^jdbc:/i, ''))
  } catch {
    throw Error('无法识别连接地址，请检查协议、主机和端口。')
  }
  const kind: Kind = url.protocol === 'mysql:' ? 'mysql' : 'postgres'
  if (!['mysql:', 'postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || url.hash)
    throw Error('支持 MySQL、PostgreSQL 连接 URL，特殊字符请先编码。')
  const params = new Map<string, string>()
  url.searchParams.forEach((v, k) => params.set(k.toLowerCase().replaceAll('-', ''), v))
  const tlsMode = params.get('sslmode') ?? params.get('usessl') ?? params.get('ssl')
  const host = decodeURIComponent(url.hostname.replace(/^\[|\]$/g, ''))
  const port = Number(url.port || (kind === 'mysql' ? 3306 : 5432))
  if (!port) throw Error('端口号无效')
  const fields = {
    host,
    port,
    kind,
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username) || params.get('user') || params.get('username') || '',
    schema: kind === 'postgres' ? (params.get('currentschema') ?? '') : '',
    ...(tlsMode === undefined ? {} : { tls: !/^(?:false|disabled?|off|0)$/i.test(tlsMode) }),
  }
  const password = decodeURIComponent(url.password) || params.get('password') || ''
  const ignored = Array.from(params.keys()).filter(
    (k) => !['user', 'username', 'password', 'currentschema', 'sslmode', 'usessl', 'ssl'].includes(k),
  )
  return { fields, password, ignored: ignored.length }
}
export function quoted(kind: Kind | undefined, name: string) {
  const mark = kind === 'mysql' ? '`' : '"'
  return mark + name.replaceAll(mark, mark + mark) + mark
}
function groupSegments(path: string) {
  return path
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
}
export function groupPath(path = '') {
  return groupSegments(path).join('/')
}
export function groupedPaths(groups: string[]) {
  type Branch = Map<string, Branch>
  const root: Branch = new Map()
  for (const group of groups) {
    let branch = root
    for (const name of groupSegments(group)) {
      if (!branch.has(name)) branch.set(name, new Map())
      branch = branch.get(name)!
    }
  }
  const paths: string[] = []
  function append(branch: Branch, prefix: string) {
    for (const [name, children] of branch) {
      const path = prefix + name
      paths.push(path)
      append(children, path + '/')
    }
  }
  append(root, '')
  return paths
}
