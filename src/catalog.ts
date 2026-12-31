import { run } from './api'
import type { Catalog, JoinKey } from './types'

const tables = new Map<string, Promise<Catalog>>()
const keys = new Map<string, Promise<JoinKey[]>>()
export function forgetCatalog() {
  tables.clear()
  keys.clear()
}

function cached<T>(
  cache: Map<string, Promise<T>>,
  id: string,
  db: string,
  schema: string,
  action: 'catalog' | 'joinKeys',
) {
  const key = JSON.stringify([id, db, schema])
  let task = cache.get(key)
  if (!task) {
    task = run<T>(id, db, { action, schema })
    cache.set(key, task)
    if (cache.size > 16) cache.delete(cache.keys().next().value!)
    task.catch(() => {
      if (cache.get(key) === task) cache.delete(key)
    })
  }
  return task
}

export function completionCatalog(id: string, db: string) {
  return {
    catalog: (schema: string) => cached(tables, id, db, schema, 'catalog'),
    joinKeys: (schema: string) => cached(keys, id, db, schema, 'joinKeys'),
  }
}
