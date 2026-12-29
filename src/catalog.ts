import { run } from './api'
import { demoId, type Profile, type Catalog } from './types'
import type { SQLNamespace } from '@codemirror/lang-sql'
const cache = new Map<string, Promise<Catalog>>()
export function forgetCatalog() {
  cache.clear()
}
export function catalog(p: Profile, db: string, schema?: string) {
  const name = p.id === demoId ? 'main' : p.kind === 'mysql' ? db : schema || ''
  const key = JSON.stringify([p.id, db, name])
  let task = cache.get(key)
  if (!task) {
    task = run<Catalog>(p.id, db, { action: 'catalog', schema: name })
    cache.set(key, task)
    if (cache.size > 16) cache.delete(cache.keys().next().value!)
    task.catch(() => {
      if (cache.get(key) === task) cache.delete(key)
    })
  }
  return task
}
export function completionSchema(rows: Catalog, namespace: string) {
  const fields: Record<string, { label: string; type: string; detail: string }[]> = Object.create(null)
  const notes = new Map()
  for (const [table, name, ty, note, description] of rows) {
    ;(fields[table] ??= []).push({
      label: name,
      type: 'property',
      detail: [ty, note].filter(Boolean).join(' · '),
    })
    if (description) notes.set(table, description)
  }
  const tables: SQLNamespace = Object.fromEntries(
    Object.entries(fields).map(([label, children]) => [
      label,
      { self: { label, type: 'class', detail: notes.get(label) }, children },
    ]),
  )
  return namespace ? { schema: { [namespace]: tables }, defaultSchema: namespace } : { schema: tables }
}
