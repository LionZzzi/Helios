import type { Mode, Point } from './layout'
import type { Virtual } from './model'
import { ref } from 'vue'
import type { Profile, Tab } from '../types'

export type View = {
  schema: string
  shown: string[] | null
  mode: Mode
  positions: Record<string, Point>
}
export type LocalDiagram = { notes: Record<string, string>; links: Virtual[]; view?: View }
export const empty = (): LocalDiagram => ({ notes: {}, links: [] })
const prefix = (id: string) => 'helios.er.' + encodeURIComponent(id) + '.'
export function storageKey(p: Profile, db: string) {
  return (
    prefix(p.id) +
    JSON.stringify([p.kind, p.host, p.port, p.user, p.ssh?.host, p.ssh?.port, p.ssh?.user, db])
  )
}
// The database tab keeps the original storage key. Table, schema and named
// diagrams have independent positions, notes and virtual relationships.
export function diagramKey(p: Profile, tab: Tab) {
  const root = storageKey(p, tab.db)
  if (tab.erName) return namedKey(p, tab.db, tab.erName)
  if (tab.table || tab.schema) return root + '.scope.' + JSON.stringify([tab.schema, tab.table?.name])
  return root
}
export const diagramNamesChanged = ref(0)
export function namedKey(p: Profile, db: string, name: string) {
  return storageKey(p, db) + '.name.' + name
}
export function namedDiagrams(p: Profile, db: string) {
  const start = namedKey(p, db, '')
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(start))
    .map((k) => k.slice(start.length))
    .sort((a, b) => a.localeCompare(b))
}

export function readDiagram(key: string): LocalDiagram {
  const data = JSON.parse(localStorage.getItem(key) ?? 'null') as LocalDiagram | null
  if (!data) return empty()
  const view = data.view
  if (
    !Array.isArray(data.links) ||
    !data.notes ||
    !Object.values(data.notes).every((s) => typeof s === 'string') ||
    (view &&
      (typeof view.schema !== 'string' ||
        !['all', 'keys', 'tables'].includes(view.mode) ||
        (view.shown !== null &&
          (!Array.isArray(view.shown) || !view.shown.every((id) => typeof id === 'string'))) ||
        !view.positions ||
        !Object.values(view.positions).every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))) ||
    !data.links.every(
      (link) =>
        typeof link.name === 'string' &&
        typeof link.from === 'string' &&
        typeof link.to === 'string' &&
        Array.isArray(link.pairs) &&
        link.pairs.every(
          (pair) => Array.isArray(pair) && pair.length === 2 && pair.every((c) => typeof c === 'string'),
        ),
    )
  )
    throw Error('本机 ER 图数据格式有误')
  return data
}

export function removeDiagrams(id: string) {
  // A dotted id must not match another profile with a shared prefix.
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix(id) + '[')) localStorage.removeItem(key)
  }
}
