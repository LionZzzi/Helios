import { computed, reactive, shallowRef, watch } from 'vue'
import {
  connect,
  disconnect,
  run,
  saveSecret,
  message,
  ping,
  reconnect,
  desktop,
  openSql,
  lastActivity,
  readingResult,
} from './api'
import { forgetCatalog } from './catalog'
import {
  dark,
  prefs,
  savePreferences,
  forgetTableDefaults,
  type Preferences,
  type PreferenceKey,
} from './preferences'
import { removeDiagrams } from './er/storage'
import { groupedPaths } from './connections'
import {
  type Cell,
  type Profile,
  type Tab,
  type Table,
  type Snippet,
  type Log,
  type Kind,
  type ServerInfo,
} from './types'

function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('helios.' + key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export const uid = () => crypto.randomUUID()
type Confirmation = {
  title: string
  detail: string
  accept: string
  code?: string
  danger?: boolean
  answer: (yes: boolean) => void
}
type LineageSource =
  | { mode: 'sql'; sql: string }
  | { mode: 'upstream'; sql: string; definitions: boolean }
  | { mode: 'dependencies'; object: Table }
export type DdlTarget = { profile: Profile; db: string; table: Table; column?: string }
export const w = reactive({
  profiles: stored<Profile[]>('profiles', []),
  recentIds: stored<string[]>('recentIds', []),
  library: stored<Snippet[]>('library', []),
  history: prefs.keepHistory ? stored<Log[]>('history', []).slice(0, prefs.historyLimit) : [],
  groups: stored<string[]>('groups', []),
  folded: stored<string[]>('folded', []),
  importing: false,
  servers: {} as Record<string, ServerInfo>,
  lost: new Set<string>(),
  lineageFlow: stored<boolean | null>('lineageFlow', null),
  lineageHideCtes: stored('lineageHideCtes', false),
  lineageCatalogOpen: stored('lineageCatalogOpen', false),
  module: 'database' as 'database' | 'lineage',
  lineageScan: null as Pick<Tab, 'id' | 'db' | 'schema'> | null,
  lineageInput: null as null | {
    source: LineageSource
    dialect: Kind
    id: string
    db: string
    schema: string
  },
  lineageDirty: false,
  lineageDraftDirty: false,
  sidebar: true,
  leftWidth: stored('leftWidth', 232),
  rightWidth: stored('rightWidth', 285),
  ddlWidth: stored('ddlWidth', 440),
  panel: '' as '' | 'history' | 'library' | DdlTarget,
  tabs: [] as Tab[],
  current: '',
  chosen: '',
  db: '',
  schema: '',
  online: new Set<string>(),
  busy: new Set<string>(),
  transferIds: new Set<string>(),
  databases: {} as Record<string, string[]>,
  revision: 0,
  connection: null as null | {
    profile?: Profile
    login?: boolean
    openQuery?: boolean
    copy?: boolean
    group?: string
  },
  confirm: null as null | Confirmation,
  toast: '',
  isError: false,
})
for (const k of [
  'profiles',
  'recentIds',
  'library',
  'groups',
  'folded',
  'lineageFlow',
  'lineageHideCtes',
  'lineageCatalogOpen',
  'leftWidth',
  'rightWidth',
  'ddlWidth',
] as const) {
  watch(
    () => w[k],
    (value) => {
      try {
        localStorage.setItem('helios.' + k, JSON.stringify(value))
      } catch {
        notify('本机存储空间不足，设置未保存', true)
      }
    },
    { deep: true },
  )
}
// 旧版内置连接使用固定标识。只迁移该连接产生的记录，不按库名或 SQL 匹配。
const retiredId = 'offline'
const retired = !w.profiles.some((p) => p.id === retiredId)
const sessionTabs = stored<{ tabs: Tab[]; current: string }>('workspace', { tabs: [], current: '' })
if (prefs.keepDrafts && Array.isArray(sessionTabs?.tabs)) {
  w.tabs = sessionTabs.tabs
    .filter(
      (t) =>
        t &&
        !(retired && t.id === retiredId) &&
        typeof t.sql === 'string' &&
        (t.type === 'query' ||
          (t.type === 'er' && !!t.db && w.profiles.some((p) => p.id === t.id)) ||
          (t.type === 'access' && w.profiles.some((p) => p.id === t.id && !p.hideUsers)) ||
          ((t.type === 'table' || t.type === 'structure') &&
            t.table &&
            w.profiles.some((p) => p.id === t.id))),
    )
    .map((t) => ({
      key: t.key,
      id: w.profiles.some((p) => p.id === t.id) ? t.id : '',
      type: t.type,
      table: t.table,
      erName: t.erName,
      db: t.db,
      schema: t.schema,
      title: t.title,
      sql: t.sql,
      file: t.file,
      dirty: t.type === 'query' && t.dirty,
      busy: false,
      refresh: 0,
    }))
  const selected = w.tabs.find((t) => t.key === sessionTabs.current) ?? w.tabs[0]
  if (selected) {
    w.current = selected.key
    w.chosen = selected.id
    w.db = selected.db
    w.schema = selected.schema ?? ''
  }
}
let previousTab = ''
function persistSession() {
  if (!prefs.keepDrafts) {
    localStorage.removeItem('helios.workspace')
    return true
  }
  const tabs = w.tabs
    .filter((t) => t.type !== 'settings')
    .map(({ key, id, type, title, db, schema, sql, dirty, file, table, erName }) => ({
      key,
      id,
      type,
      title,
      db,
      schema,
      sql,
      dirty,
      file,
      table,
      erName,
    }))
  try {
    const target = active.value?.type === 'settings' ? previousTab : w.current
    const current = tabs.some((t) => t.key === target) ? target : tabs.at(-1)?.key
    localStorage.setItem('helios.workspace', JSON.stringify({ tabs, current }))
    return true
  } catch {
    notify('本机空间不足，查询草稿未能保存，请另存为 SQL 文件', true)
    return false
  }
}
let draftTimer: number
watch(
  () => [w.tabs, w.current],
  () => {
    clearTimeout(draftTimer)
    draftTimer = window.setTimeout(persistSession, 180)
  },
  { deep: true },
)
watch(
  () => prefs.keepDrafts,
  () => persistSession(),
)
window.addEventListener('pagehide', persistSession)
export function flushDrafts() {
  clearTimeout(draftTimer)
  return persistSession()
}
watch(
  () => prefs.historyLimit,
  (limit) => {
    if (w.history.length > limit) w.history.length = limit
  },
)
watch(
  () => [prefs.keepHistory, w.history],
  () => {
    try {
      if (prefs.keepHistory) localStorage.setItem('helios.history', JSON.stringify(w.history))
      else localStorage.removeItem('helios.history')
    } catch {
      notify('存储空间不足，历史记录未保存', true)
    }
  },
  { deep: true },
)
if (retired) {
  if (w.recentIds.includes(retiredId)) w.recentIds = w.recentIds.filter((id) => id !== retiredId)
  if (w.history.some((item) => item.id === retiredId))
    w.history = w.history.filter((item) => item.id !== retiredId)
  for (const item of w.library) {
    if (item.id === retiredId) Object.assign(item, { id: '', db: '', schema: '' })
  }
}
export const allGroups = computed(() =>
  groupedPaths([...w.groups, ...w.profiles.map((p) => p.group ?? '')]),
)
watch(dark, (dark) => document.documentElement.classList.toggle('dark', dark), { immediate: true })
let toastId: number
export function notify(text: string, error = false) {
  w.toast = text
  w.isError = error
  clearTimeout(toastId)
  toastId = window.setTimeout(() => (w.toast = ''), error ? 6200 : 2600)
}
export function ask(title: string, detail: string, accept: string, code?: string, danger = false) {
  return new Promise<boolean>((resolve) => {
    if (w.confirm) return resolve(false)
    w.confirm = {
      title,
      detail,
      accept,
      code,
      danger,
      answer: (yes) => {
        w.confirm = null
        resolve(yes)
      },
    }
  })
}
watch(() => [w.revision, ...w.online], forgetCatalog, { flush: 'sync' })
export const profiles = computed(() => w.profiles)
export const active = computed(() => w.tabs.find((t) => t.key === w.current))
export const erFocused = computed(() => active.value?.type === 'er' && !!active.value.erFocus)
export const sidebarOpen = computed(() => w.sidebar && !erFocused.value)
export function toggleSidebar() {
  const open = !sidebarOpen.value
  if (active.value?.erFocus) active.value.erFocus = false
  w.sidebar = open
}
export const profileFor = (id: string) => profiles.value.find((p) => p.id === id)
export async function inspectLineage(t: Pick<Tab, 'id' | 'db' | 'schema'>, source: LineageSource) {
  if (source.mode !== 'dependencies' && !source.sql.trim()) return notify('请先输入 SQL')
  if (w.lineageDraftDirty && !(await ask('替换血缘分析中的 SQL？', '血缘面板中编辑的内容将被替换。', '替换')))
    return
  w.lineageInput = {
    source,
    dialect: profileFor(t.id)?.kind ?? 'mysql',
    id: t.id,
    db: t.db,
    schema: t.schema ?? '',
  }
  w.module = 'lineage'
}
export const label = (id: string, db: string, schema?: string) => {
  const p = profileFor(id)
  const endpoint = p?.host ? p.user + '@' + p.host + ':' + p.port : ''
  return [p?.name, endpoint, db, schema].filter(Boolean).join(' / ')
}
export function recordQuery(
  { id, db, schema }: Pick<Tab, 'id' | 'db' | 'schema'>,
  sql: string,
  ms: number,
  error: string,
) {
  const now = new Date()
  w.history.unshift({
    key: uid(),
    title: label(id, db, schema),
    id,
    db,
    schema,
    sql,
    ms,
    error,
    date: now.toLocaleDateString('sv-SE'),
    time: now.toLocaleTimeString('zh-CN', { hour12: false }),
  })
  if (w.history.length > prefs.historyLimit) w.history.length = prefs.historyLimit
}
export function choose(id: string, db?: string, schema?: string) {
  w.schema = profileFor(id)?.kind === 'postgres' ? (schema ?? '') : ''
  w.chosen = id
  w.db = db ?? defaultDatabase(profileFor(id))
  if (id && w.online.has(id) && w.recentIds[0] !== id) {
    w.recentIds = [id, ...w.recentIds.filter((key) => key !== id)].slice(0, 5)
  }
}
export function activate(t: Tab) {
  if (t.type === 'settings' && w.current !== t.key) previousTab = w.current
  w.current = t.key
  if (t.type !== 'settings') choose(t.id, t.db, t.table?.schema || t.schema)
}
export const settingTarget = shallowRef<PreferenceKey>()
export function openSettings(target?: PreferenceKey) {
  settingTarget.value = target
  w.module = 'database'
  const match = w.tabs.find((t) => t.type === 'settings')
  if (match) return activate(match)
  add({ ...tab('', '', '全局设置'), type: 'settings' })
}
export function updatePreferences(patch: Partial<Preferences>) {
  try {
    savePreferences(patch)
    return true
  } catch {
    notify('设置未保存，请检查输入和本机存储空间', true)
    return false
  }
}
function add(t: Tab) {
  w.tabs.push(t)
  activate(t)
}
function tab(id: string, db: string, title: string): Tab {
  return { id, db, title, key: uid(), sql: '', type: 'query', dirty: false, busy: false, refresh: 0 }
}
let counter = w.tabs.reduce((last, t) => Math.max(last, Number(/^查询 (\d+)$/.exec(t.title)?.[1] ?? 0)), 0)
export function newQuery(
  sql = '',
  id = w.chosen,
  db = w.db,
  schema = id === w.chosen && db === w.db ? w.schema : (profileFor(id)?.schema ?? ''),
  title?: string,
) {
  if (!profileFor(id)) {
    id = ''
    db = ''
  }
  add({
    ...tab(id, db, title ?? '查询 ' + ++counter),
    sql,
    schema: profileFor(id)?.kind === 'postgres' ? schema : '',
  })
}
export function duplicateQuery(t: Tab) {
  add({
    ...tab(t.id, t.db, t.title.replace(/\.sql$/i, '') + ' 副本'),
    schema: t.schema,
    sql: t.sql,
    dirty: !!t.sql,
  })
}
export function openTable(id: string, db: string, table: Table, type: 'table' | 'structure' = 'table') {
  const match = w.tabs.find(
    (t) =>
      t.type === type &&
      t.id === id &&
      t.db === db &&
      t.table?.schema === table.schema &&
      t.table.name === table.name,
  )
  if (match) return activate(match)
  add({ ...tab(id, db, table.name), table, type })
}
export function openEr(
  id: string,
  db: string,
  scope: { schema?: string; table?: string; name?: string } = {},
) {
  const p = profileFor(id)
  if (!p || !w.online.has(id) || !w.databases[id]?.includes(db)) return
  const schema = p.kind === 'postgres' ? (scope.schema ?? '') : ''
  const table = scope.table ? { schema: p.kind === 'mysql' ? db : schema, name: scope.table } : undefined
  const match = w.tabs.find(
    (t) =>
      t.type === 'er' &&
      t.id === id &&
      t.db === db &&
      t.schema === schema &&
      t.table?.name === scope.table &&
      t.erName === scope.name,
  )
  if (match) return activate(match)
  add({
    ...tab(id, db, scope.name ?? scope.table ?? 'ER 图'),
    type: 'er',
    schema,
    table,
    erName: scope.name,
  })
}
export function openAccess(p: Profile) {
  if (p.hideUsers || !w.online.has(p.id)) return
  const match = w.tabs.find((t) => t.type === 'access' && t.id === p.id)
  if (match) return activate(match)
  const db = (w.chosen === p.id && w.db) || defaultDatabase(p)
  const schema = p.kind === 'postgres' ? (w.chosen === p.id && w.schema) || p.schema || 'public' : ''
  add({ ...tab(p.id, db, '用户与权限'), type: 'access', schema })
}
export function openSnippet(s: Snippet) {
  s.openCount = (s.openCount ?? 0) + 1
  s.lastOpened = Date.now()
  newQuery(s.sql, s.id, s.db, s.schema ?? '', s.title + '.sql')
}
export function tabTitleParts(t: Tab): [name: string, context?: string] {
  if (t.type === 'er') {
    const target = [t.db, t.schema].filter(Boolean).join('.')
    const name = t.erName ?? t.table?.name
    return name ? ['ER · ' + name, '@' + target] : ['ER · ' + target]
  }
  if (t.type === 'access') {
    const connection = profileFor(t.id)?.name
    return connection ? [t.title, '@' + connection] : [t.title]
  }
  if (t.table) {
    const name = (t.type === 'structure' ? '结构 · ' : '') + t.table.name
    return [name, '@' + t.db + (t.table.schema !== t.db ? '.' + t.table.schema : '')]
  }
  const context = (t.db ? '@' + t.db : '') + (t.schema ? '.' + t.schema : '')
  return context ? [t.title, context] : [t.title]
}
export function tabTitle(t: Tab) {
  return tabTitleParts(t).join('')
}
export async function closeTabs(tabs: Tab[]) {
  const keys = new Set(tabs.map((t) => t.key))
  const targets = w.tabs.filter((t) => keys.has(t.key))
  if (!targets.length) return
  if (targets.some((t) => t.busy)) return notify('操作进行中，请稍后关闭')
  if (targets.length === 1 && ['structure', 'access'].includes(targets[0].type) && targets[0].dirty) {
    activate(targets[0])
    targets[0].confirmClose = true
    return
  }
  const transactions = targets.filter((t) => t.transaction)
  const warnings = [
    targets.some((t) => t.dirty && t.type === 'settings') && '尚未应用的设置会被丢弃。',
    targets.some((t) => t.dirty && t.type === 'query') && '尚未保存的 SQL 会被丢弃。',
    targets.some((t) => t.dirty && t.type === 'access') && '尚未应用的权限变更会被丢弃。',
    targets.some((t) => t.dirty && t.type === 'table') && '尚未提交的表格变更会被丢弃。',
    targets.some((t) => t.dirty && t.type === 'structure') && '尚未生成 SQL 的结构变更会被丢弃。',
    transactions.length > 0 && '未提交的事务会回滚。',
  ].filter(Boolean)
  if (warnings.length) {
    const affected = targets
      .filter((t) => t.dirty || t.transaction)
      .map((t) => [profileFor(t.id)?.name, tabTitle(t)].filter(Boolean).join(' / '))
    const confirmed = await ask(
      targets.length === 1 ? '关闭标签页？' : '关闭 ' + targets.length + ' 个标签页？',
      warnings.join(''),
      transactions.length ? '回滚并关闭' : '丢弃并关闭',
      affected.join('\n'),
      true,
    )
    if (!confirmed || targets.some((t) => t.busy)) return
  }
  if (transactions.length) {
    // Close only after all rollbacks finish. An editor can still receive input while waiting.
    const sql = targets.map((t) => t.sql)
    for (const t of targets) t.busy = true
    try {
      for (const t of transactions) {
        try {
          await run(t.id, t.db, { action: 'transaction', token: t.transaction!, op: 'rollback' })
        } finally {
          t.transaction = undefined
        }
      }
    } catch (e) {
      return notify('回滚失败，标签页已保留。' + message(e), true)
    } finally {
      for (const t of targets) t.busy = false
    }
    if (targets.some((t, i) => t.sql !== sql[i])) return notify('回滚期间 SQL 有改动，标签页已保留')
  }
  const current = w.tabs.findIndex((t) => t.key === w.current)
  const remaining = w.tabs.filter((t) => !keys.has(t.key))
  if (keys.has(w.current)) {
    const back =
      active.value?.type === 'settings' ? remaining.find((t) => t.key === previousTab) : undefined
    const next = back ?? w.tabs.slice(current + 1).find((t) => !keys.has(t.key)) ?? remaining.at(-1)
    if (next) activate(next)
    else w.current = ''
  }
  w.tabs = remaining
}
export async function reloadDbs(p: Profile) {
  const rows = await run<string[][]>(p.id, '', { action: 'databases' })
  w.databases[p.id] = rows
    .map((r) => r[0])
    .filter((db) => !p.visibleDatabases?.length || p.visibleDatabases.includes(db) || db === p.database)
}
export function setDefaultTarget(p: Profile, db: string, schema = '') {
  p.database = db
  p.schema = p.kind === 'postgres' ? schema : ''
  choose(p.id, db, p.schema)
  notify('新查询将使用 ' + db + (p.schema ? '.' + p.schema : ''))
}
export function defaultDatabase(p?: Profile) {
  if (!p) return ''
  if (p.database) return p.database
  if (p.kind === 'postgres')
    return p.visibleDatabases?.length && !p.visibleDatabases.includes('postgres')
      ? (w.databases[p.id]?.[0] ?? 'postgres')
      : 'postgres'
  return (
    w.databases[p.id]?.find(
      (name) => !['sys', 'mysql', 'information_schema', 'performance_schema'].includes(name),
    ) ?? ''
  )
}
// Applying a shorter idle default must not disconnect a running session.
const sessionIdleDefaults = new Map<string, number>()
export async function start(p: Profile, password?: string | null) {
  if (w.busy.has(p.id)) return
  if (!p.remember && password === undefined) {
    w.connection = { profile: p, login: true }
    return
  }
  w.busy.add(p.id)
  try {
    const idleDefault = prefs.idleDisconnect
    w.servers[p.id] = await connect(p, password ?? null)
    try {
      await reloadDbs(p)
    } catch (e) {
      await disconnect(p.id)
      throw e
    }
    sessionIdleDefaults.set(p.id, idleDefault)
    w.online.add(p.id)
    retries.delete(p.id)
    w.lost.delete(p.id)
    choose(p.id, defaultDatabase(p), p.schema)
    refreshObjectTabs(p.id)
    w.sidebar = true
  } finally {
    w.busy.delete(p.id)
  }
}
export async function open(p: Profile) {
  if (w.online.has(p.id)) {
    choose(p.id)
    return
  }
  try {
    await start(p)
  } catch (e) {
    notify(message(e), true)
  }
}
// A quick-start row targets its own profile, even when a different one was
// previously selected. Continue after sign-in only when it succeeds.
export async function quickQuery(p: Profile) {
  if (w.busy.has(p.id)) return
  if (w.lost.has(p.id)) {
    await recover(p)
    if (!w.online.has(p.id)) return
  }
  if (w.online.has(p.id)) {
    newQuery('', p.id, defaultDatabase(p), p.schema ?? '')
  } else if (!p.remember) {
    w.connection = { profile: p, login: true, openQuery: true }
  } else {
    try {
      await start(p)
      newQuery('', p.id, defaultDatabase(p), p.schema ?? '')
    } catch (e) {
      notify(message(e), true)
    }
  }
}
export async function stop(id: string, keepQueries = false) {
  if (w.transferIds.has(id)) {
    notify('正在传输数据，请先停止传输', true)
    return false
  }
  const related = w.tabs.filter((t) => t.id === id)
  if (related.some((t) => t.busy)) {
    notify('请等待执行完成')
    return false
  }
  if (related.some((t) => t.transaction || (t.dirty && (!keepQueries || t.type !== 'query')))) {
    const note = keepQueries
      ? '未提交的事务将回滚，表格、结构和权限变更将丢弃，SQL 草稿保留。'
      : '连接相关的标签页将关闭，未保存的修改将丢弃，未提交的事务将回滚。'
    if (!(await ask('确认断开连接？', note, '断开连接', undefined, true))) return false
  }
  try {
    w.busy.add(id)
    await disconnect(id)
    sessionIdleDefaults.delete(id)
    w.tabs = w.tabs.filter((t) => t.id !== id || (keepQueries && t.type === 'query'))
    for (const t of w.tabs)
      if (t.id === id) {
        t.transaction = undefined
        t.resultVersion = (t.resultVersion ?? 0) + 1
      }
    w.lost.delete(id)
    delete w.servers[id]
    if (!active.value) w.current = w.tabs.at(-1)?.key ?? ''
    if (w.chosen === id)
      choose(active.value?.id ?? '', active.value?.db, active.value?.schema ?? active.value?.table?.schema)
    w.online.delete(id)
    delete w.databases[id]
    return true
  } catch (e) {
    notify(message(e), true)
    return false
  } finally {
    w.busy.delete(id)
  }
}
export async function remove(p: Profile) {
  if (
    !(await ask(
      '删除连接配置？',
      p.name + ' 的本地配置和已保存密码将被删除，服务器数据不受影响。',
      '删除配置',
      undefined,
      true,
    ))
  )
    return
  if ((w.online.has(p.id) || w.lost.has(p.id)) && !(await stop(p.id, true))) return
  for (const t of w.tabs)
    if (t.id === p.id) {
      t.id = ''
      t.db = ''
      t.schema = ''
    }
  try {
    await saveSecret(p)
    removeDiagrams(p.id)
    forgetTableDefaults(p.id)
    w.profiles = w.profiles.filter((i) => i.id !== p.id)
    w.recentIds = w.recentIds.filter((id) => id !== p.id)
  } catch (e) {
    notify(message(e), true)
  }
}
export function resize(e: PointerEvent, change: (dx: number, dy: number) => void, done?: () => void) {
  e.preventDefault()
  const move = (m: PointerEvent) => change(m.clientX - e.clientX, m.clientY - e.clientY)
  function end() {
    document.body.classList.remove('resizing')
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    done?.()
  }
  document.body.classList.add('resizing')
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}
// Text alone cannot distinguish SQL NULL or DEFAULT from strings with the same spelling.
type RowCopy = { tabKey: string; fields: Map<string, Cell | undefined>; clipboardText?: string }
export const copiedRow = shallowRef<RowCopy>()
export async function copy(text: string, row?: RowCopy) {
  copiedRow.value = row
  try {
    await navigator.clipboard.writeText(text)
    if (row) row.clipboardText = text
    notify(row ? '已复制整行，可粘贴到新增行' : '已复制')
  } catch {
    if (row) notify('已复制整行，仅可在本表内粘贴')
    else notify('无法访问剪贴板', true)
  }
}

export function refreshObjectTabs(id: string, db?: string, sql?: string) {
  // A reconnect or transaction commit has no single statement to inspect.
  const accessChanged = !sql || /\b(grant|revoke|(create|alter|drop|rename)\s+(user|role))\b/i.test(sql)
  for (const t of w.tabs) {
    if (t.id !== id || t.dirty || t.busy) continue
    if (t.type === 'er') {
      if (!sql && (!db || db === t.db)) t.refresh++
    } else if (t.type === 'access' ? accessChanged : t.table && (!db || db === t.db)) t.refresh++
  }
}
export async function openScript() {
  try {
    const result = await openSql()
    if (result) {
      newQuery(result.sql, w.chosen, w.db, w.schema, result.name)
      if (active.value) active.value.file = true
    }
  } catch (e) {
    notify(message(e), true)
  }
}
const checking = new Set<string>()
const retries = new Map<string, number>()
export async function recover(p: Profile, manual = true) {
  const id = p.id
  if (w.busy.has(id) || w.transferIds.has(id)) return
  if (w.tabs.some((t) => t.id === id && (t.busy || t.transaction))) {
    if (manual) notify('请先结束当前查询或事务', true)
    return
  }
  if (!w.online.has(id) && !w.lost.has(id)) return open(p)
  w.busy.add(id)
  try {
    const idleDefault = prefs.idleDisconnect
    w.servers[id] = await reconnect(p, !manual)
    sessionIdleDefaults.set(id, idleDefault)
    await reloadDbs(p)
    retries.delete(id)
    w.lost.delete(id)
    if (w.online.has(id)) w.revision++
    w.online.add(id)
    refreshObjectTabs(id)
    notify(p.name + ' 已重新连接')
  } catch (e) {
    w.online.delete(id)
    w.lost.add(id)
    retries.set(id, (retries.get(id) ?? 0) + 1)
    if (manual || retries.get(id) === 1) notify('连接已中断，草稿已保留。' + message(e), true)
  } finally {
    w.busy.delete(id)
  }
}
async function probe(id: string) {
  const p = profileFor(id)
  if (
    !p ||
    checking.has(id) ||
    w.busy.has(id) ||
    w.transferIds.has(id) ||
    readingResult(id) ||
    !w.online.has(id)
  )
    return
  if (w.tabs.some((t) => t.id === id && t.busy)) return
  checking.add(id)
  try {
    await ping(id)
  } catch {
    if (!w.online.has(id) || w.busy.has(id) || w.transferIds.has(id)) return
    if (w.tabs.some((t) => t.id === id && t.transaction)) {
      notify('连接检查失败，手动事务不会自动重连，请先核对事务状态。', true)
      return
    }
    w.online.delete(id)
    w.lost.add(id)
    await recover(p, false)
  } finally {
    checking.delete(id)
  }
}
if (desktop) {
  window.addEventListener('helios-probe', (e) => {
    setTimeout(() => void probe((e as CustomEvent).detail), 100)
  })
  window.setInterval(() => {
    for (const id of w.online) {
      const p = profileFor(id)
      const idle = p?.idleDisconnect ?? sessionIdleDefaults.get(id)
      if (
        !p ||
        !idle ||
        w.busy.has(id) ||
        w.transferIds.has(id) ||
        readingResult(id) ||
        w.confirm ||
        w.connection
      )
        continue
      if (Date.now() - (lastActivity.get(id) ?? Date.now()) < idle * 1000) continue
      if (w.tabs.some((t) => t.id === id && (t.busy || t.transaction || (t.type !== 'query' && t.dirty))))
        continue
      void stop(id, true).then((ok) => {
        if (ok) notify(p.name + ' 已因空闲断开，SQL 标签已保留')
      })
    }
  }, 1000)
  window.setInterval(() => {
    for (const id of w.online) void probe(id)
    for (const id of w.lost) {
      const p = profileFor(id)
      if (p && (retries.get(id) ?? 0) < 3) void recover(p, false)
    }
  }, 30000)
}
