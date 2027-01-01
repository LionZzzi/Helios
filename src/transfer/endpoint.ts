import { computed, reactive, ref, watch } from 'vue'
import { message, run } from '../api'
import { defaultDatabase, profileFor, start, w } from '../work'
import { listGroup, pageSize } from '../objectTree'
import type { Endpoint } from './model'

export function useEndpoint(initial: Endpoint) {
  const id = ref(initial.id)
  const database = ref(initial.database)
  const schema = ref(initial.schema)
  const profile = computed(() => profileFor(id.value))
  const online = computed(() => w.online.has(id.value))
  const databases = computed(() => w.databases[id.value] ?? [])
  const schemas = ref<string[]>([])
  const tables = ref<string[]>([])
  const loading = ref(false)
  const error = ref('')
  const revision = ref(0)
  const address = computed(() => ({ id: id.value, database: database.value, schema: schema.value }))
  const ready = computed(
    () => !!(online.value && database.value && schema.value && !error.value && !loading.value),
  )
  function set(end: Endpoint) {
    id.value = end.id
    database.value = end.database
    schema.value = end.schema
  }
  async function connect() {
    if (!profile.value) return
    error.value = ''
    try {
      await start(profile.value)
    } catch (e) {
      error.value = message(e)
    }
  }
  watch(
    [id, online, databases],
    () => {
      if (!online.value) return
      const preferred = defaultDatabase(profile.value)
      if (!databases.value.includes(database.value))
        database.value = databases.value.includes(preferred) ? preferred : (databases.value[0] ?? '')
    },
    { immediate: true },
  )
  watch(
    [id, online, database, revision],
    async (_, __, cleanup) => {
      let current = true
      cleanup(() => (current = false))
      error.value = ''
      schemas.value = []
      tables.value = []
      loading.value = false
      if (!online.value) return
      if (!database.value) {
        error.value = '没有可用数据库'
        return
      }
      if (profile.value?.kind === 'mysql') {
        schema.value = database.value
        schemas.value = [database.value]
        return
      }
      loading.value = true
      try {
        const values = await run<string[][]>(id.value, database.value, { action: 'schemas' })
        if (!current) return
        schemas.value = values.map((s) => s[0])
        const preferred = [schema.value, profile.value?.schema, 'public'].find(
          (name) => name && schemas.value.includes(name),
        )
        schema.value = preferred || schemas.value[0] || ''
        if (!schema.value) error.value = '没有可用模式'
      } catch (e) {
        if (current) error.value = message(e)
      } finally {
        if (current) loading.value = false
      }
    },
    { immediate: true },
  )
  watch(
    [address, schemas],
    async ([end, list], _, cleanup) => {
      let current = true
      cleanup(() => (current = false))
      tables.value = []
      const p = profile.value
      if (!p || !online.value || !list.includes(end.schema)) return
      loading.value = true
      error.value = ''
      const names: string[] = []
      try {
        for (let offset = 0; current; offset += pageSize) {
          const rows = await listGroup(
            p,
            { kind: 'group', label: '', group: 'tables', db: end.database, schema: end.schema },
            offset,
          )
          if (!current) return
          names.push(...rows.slice(0, pageSize).map((n) => n.label))
          if (rows.length <= pageSize) break
        }
        if (current) tables.value = names
      } catch (e) {
        if (current) error.value = message(e)
      } finally {
        if (current) loading.value = false
      }
    },
    { immediate: true },
  )
  return reactive({
    id,
    database,
    schema,
    profile,
    online,
    databases,
    schemas,
    tables,
    loading,
    error,
    ready,
    address,
    set,
    connect,
    retry: () => revision.value++,
  })
}
export type TransferEndpoint = ReturnType<typeof useEndpoint>
