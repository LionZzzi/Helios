import { computed, reactive, ref } from 'vue'
import { defaultRules } from './sql/parameters'
import {
  actions,
  actionNames,
  assignable,
  conflict,
  formatShortcut,
  isShortcut,
  shortcuts,
  type Shortcut,
} from './shortcuts'
import type { Tab, Profile } from './types'

export const timeouts = [
  ['connectTimeout', '连接超时', 1, 300, '等待建立或获取数据库连接的时间。'],
  ['queryTimeout', '查询超时', 1, 86400, '单次查询的最长等待时间。'],
  ['idleTimeout', '空闲超时', 1, 86400, '回收连接池内闲置的连接。'],
  ['idleDisconnect', '空闲断开', 0, 86400, '空闲达到指定时间后断开连接。设为 0 则不自动断开。'],
] as const

export const defaults = {
  theme: 'light' as 'light' | 'dark' | 'system',
  zoom: 100,
  editorFont: 'system',
  editorSize: 15,
  lineNumbers: true,
  wrapLines: false,
  autocomplete: true,
  sqlDiagnostics: true,
  sqlHover: true,
  indent: 2,
  keywordCase: 'upper' as 'upper' | 'lower' | 'preserve',
  ...defaultRules(),
  tablePageSize: 100,
  queryBatchSize: 500,
  queryAutoFetch: true,
  stripes: true,
  nullLabel: 'NULL',
  connectTimeout: 10,
  queryTimeout: 90,
  idleTimeout: 600,
  idleDisconnect: 0,
  keepHistory: true,
  keepDrafts: true,
  historyLimit: 500,
  previewReads: false,
  confirmDelete: false,
  ...shortcuts,
}
export type Preferences = typeof defaults
export type PreferenceKey = keyof Preferences
export const keys = Object.keys(defaults) as PreferenceKey[]
export const zoomLevels = [90, 100, 110, 120]
export const pageSizes = [25, 50, 100, 200, 500, 1000]
export const batchSizes = [100, 200, 500, 1000, 5000]
export const historyLimits = [100, 300, 500, 1000, 2000]
export const fonts: Record<string, string> = {
  system: '系统等宽字体',
  Menlo: 'Menlo',
  Monaco: 'Monaco',
  Consolas: 'Consolas',
  'Courier New': 'Courier New',
}
export function fontFamily(font: string) {
  return font === 'system' ? 'var(--mono)' : '"' + font + '", var(--mono)'
}

export function valid(key: PreferenceKey, value: unknown) {
  if (isShortcut(key)) return typeof value === 'string' && assignable(value)
  const timeout = timeouts.find(([name]) => name === key)
  if (timeout)
    return (
      typeof value === 'number' && Number.isInteger(value) && value >= timeout[2] && value <= timeout[3]
    )
  switch (key) {
    case 'historyLimit':
      return typeof value === 'number' && historyLimits.includes(value)
    case 'tablePageSize':
      return typeof value === 'number' && pageSizes.includes(value)
    case 'queryBatchSize':
      return typeof value === 'number' && batchSizes.includes(value)
    case 'nullLabel':
      return value === 'NULL' || value === '∅' || value === '(空值)'
    case 'indent':
      return value === 2 || value === 4 || value === 8
    case 'keywordCase':
      return value === 'upper' || value === 'lower' || value === 'preserve'
    case 'theme':
      return ['light', 'dark', 'system'].includes(String(value)) && typeof value === 'string'
    case 'zoom':
      return typeof value === 'number' && zoomLevels.includes(value)
    case 'editorFont':
      return typeof value === 'string' && Object.hasOwn(fonts, value)
    case 'editorSize':
      return typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 26
    default:
      return typeof value === 'boolean'
  }
}

export function queryRules() {
  const { named, native, braces, brackets } = prefs
  return { named, native, braces, brackets }
}

function load<K extends PreferenceKey>(key: K): Preferences[K] {
  try {
    const saved = localStorage.getItem('helios.' + key)
    if (key === 'theme' && saved === null && localStorage.getItem('helios.dark') === 'true')
      return 'dark' as Preferences[K]
    const value = JSON.parse(saved ?? 'null')
    if (valid(key, value)) return value
  } catch {
    /* Ignore a damaged key without dropping other preferences. */
  }
  return defaults[key]
}

export const prefs = reactive(Object.fromEntries(keys.map((k) => [k, load(k)])) as Preferences)
if (actions.some((key) => conflict(prefs, key))) Object.assign(prefs, shortcuts)
export function shortcutTitle(key: Shortcut, name = actionNames[key]) {
  return name + ' (' + formatShortcut(prefs[key]) + ')'
}
export function connectionTimeouts(p: Profile) {
  return {
    connectTimeout: p.connectTimeout ?? prefs.connectTimeout,
    queryTimeout: p.queryTimeout ?? prefs.queryTimeout,
    idleTimeout: p.idleTimeout ?? prefs.idleTimeout,
  }
}
const pagePrefix = (id: string) => 'helios.tablePage.' + encodeURIComponent(id) + '.'
export function pageKey(tab: Tab) {
  return pagePrefix(tab.id) + JSON.stringify([tab.db, tab.table?.schema, tab.table?.name])
}
export function tableDefault(tab: Tab) {
  try {
    const size = Number(localStorage.getItem(pageKey(tab)))
    if (pageSizes.includes(size)) return size
  } catch {
    /* Local storage may be unavailable. */
  }
}
export function forgetTableDefaults(id: string) {
  for (const name of Object.keys(localStorage)) {
    if (name.startsWith(pagePrefix(id) + '[')) localStorage.removeItem(name)
  }
}
const system = window.matchMedia('(prefers-color-scheme: dark)')
export const systemDark = ref(system.matches)
system.addEventListener('change', (e) => {
  systemDark.value = e.matches
})
export const dark = computed(() => (prefs.theme === 'system' ? systemDark.value : prefs.theme === 'dark'))

// Keep the existing per-preference keys. Publish the patch only after every write succeeds.
export function savePreferences(patch: Partial<Preferences>) {
  const changed = keys.filter((k) => Object.hasOwn(patch, k) && patch[k] !== prefs[k])
  if (changed.some((k) => !valid(k, patch[k]))) throw Error('请检查设置值')
  const next = { ...prefs, ...patch }
  if (actions.some((k) => conflict(next, k))) throw Error('快捷键冲突')
  const previous = new Map<string, string | null>()
  try {
    for (const k of changed) {
      const name = 'helios.' + k
      previous.set(name, localStorage.getItem(name))
      localStorage.setItem(name, JSON.stringify(patch[k]))
    }
  } catch (error) {
    for (const [name, value] of [...previous].reverse()) {
      if (value === null) localStorage.removeItem(name)
      else localStorage.setItem(name, value)
    }
    throw error
  }
  Object.assign(prefs, patch)
}
