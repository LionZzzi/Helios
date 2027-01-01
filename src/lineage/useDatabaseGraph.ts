import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { message, run } from '../api'
import { w } from '../work'
import { scanDatabase, type ScanResult } from './scan'
import type { useLineage } from './useLineage'

// A scan belongs only to the current connection and database. Never follow a
// fallback connection when a menu request loses its target during navigation.
export function useDatabaseGraph(analysis: ReturnType<typeof useLineage>) {
  const { available, connection, database, databases, profile, setConnection } = analysis
  const selected = ref('')
  const active = ref(false)
  const recent = ref<string[]>([])
  const summary = shallowRef<ScanResult>()
  const updated = ref('')
  const progress = shallowRef<{ stage: string; current: number; total: number }>()
  const error = ref('')
  const ready = computed(() => !!profile.value && databases.value.includes(database.value))
  const postgres = computed(() => profile.value?.kind === 'postgres')
  const schema = ref('')
  const schemas = ref<string[]>([])
  const schemaError = ref('')
  const listing = shallowRef<Promise<string[][]>>()
  let pending: AbortController | undefined

  function cancel() {
    pending?.abort()
    pending = undefined
    progress.value = undefined
  }
  function reset() {
    cancel()
    summary.value = undefined
    recent.value = []
    selected.value = error.value = updated.value = ''
  }
  watch(
    [connection, database, ready, () => w.revision],
    () => {
      listing.value = undefined
      schemaError.value = ''
      schemas.value = []
      schema.value = ''
      reset()
      active.value = false
    },
    { flush: 'sync' },
  )
  watch(schema, reset, { flush: 'sync' })
  watch(
    () => w.module,
    (module) => {
      if (module !== 'lineage') cancel()
    },
  )
  onBeforeUnmount(cancel)

  // The selector and a scan started from the tree can request the same list.
  // Only share in-flight reads, so a refresh picks up newly created schemas.
  async function listSchemas() {
    const request = (listing.value ??= run<string[][]>(connection.value, database.value, {
      action: 'schemas',
    }))
    try {
      const rows = await request
      if (listing.value !== request) return
      schemas.value = rows.map(([name]) => name)
      schemaError.value = ''
    } catch (e) {
      if (listing.value === request) schemaError.value = '无法读取模式列表，' + message(e)
    } finally {
      if (listing.value === request) listing.value = undefined
    }
  }

  async function start() {
    const p = profile.value
    if (!p || !ready.value || pending) return
    active.value = true
    const controller = new AbortController()
    pending = controller
    progress.value = { stage: '读取数据库目录…', current: 0, total: 0 }
    error.value = ''
    try {
      if (postgres.value) await listSchemas()
      if (pending !== controller || schemaError.value) return
      const names = postgres.value ? schemas.value : [database.value]
      if (schema.value && !names.includes(schema.value)) throw new Error('所选模式已不可用，请重新选择。')
      const target = {
        id: p.id,
        db: database.value,
        kind: p.kind,
        schemas: schema.value ? [schema.value] : names,
      }
      const data = await scanDatabase(target, controller.signal, (stage, current, total) => {
        if (pending === controller) progress.value = { stage, current, total }
      })
      if (pending !== controller) return
      summary.value = data
      updated.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      const { nodes, edges } = data.graph
      const ids = new Set(nodes.map((n) => n.id))
      recent.value = recent.value.filter((id) => ids.has(id))
      const linked = new Set(edges.flatMap(({ from, to }) => [from, to]))
      selected.value =
        nodes.find((n) => n.id === selected.value)?.id ??
        nodes.find((n) => data.definitions.get(n.id) && linked.has(n.id))?.id ??
        nodes.find((n) => linked.has(n.id))?.id ??
        nodes[0]?.id ??
        ''
    } catch (e) {
      if (pending === controller) error.value = message(e)
    } finally {
      if (pending === controller) {
        pending = undefined
        progress.value = undefined
      }
    }
  }

  watch(
    () => w.lineageScan,
    (request) => {
      if (!request) return
      w.lineageScan = null
      reset()
      setConnection(request.id, request.db)
      active.value = true
      if (!ready.value || connection.value !== request.id || database.value !== request.db) {
        error.value = '原连接或数据库已不可用，请重新选择。'
        return
      }
      schema.value = request.schema ?? ''
      void start()
    },
    { immediate: true },
  )

  watch(selected, (id) => {
    if (id) recent.value = [id, ...recent.value.filter((v) => v !== id)].slice(0, 12)
  })
  function clear() {
    reset()
    active.value = false
  }

  return reactive({
    active,
    selected,
    recent,
    clear,
    available,
    connection,
    database,
    databases,
    postgres,
    schema,
    schemas,
    schemaError,
    loadingSchemas: computed(() => !!listing.value),
    listSchemas,
    setConnection,
    ready,
    summary,
    updated,
    progress,
    error,
    start,
    cancel,
  })
}
