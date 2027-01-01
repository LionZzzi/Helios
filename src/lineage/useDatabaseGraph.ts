import { computed, onBeforeUnmount, onDeactivated, reactive, ref, shallowRef, watch } from 'vue'
import { message } from '../api'
import { w } from '../work'
import { scanDatabase, type ScanResult } from './scan'
import type { useLineage } from './useLineage'

// A scan belongs only to the current connection and database. Never follow a
// fallback connection when a menu request loses its target during navigation.
export function useDatabaseGraph(analysis: ReturnType<typeof useLineage>) {
  const { available, connection, database, databases, profile, setConnection, selected, result } = analysis
  const summary = shallowRef<ScanResult>()
  const updated = ref('')
  const progress = shallowRef<{ stage: string; current: number; total: number }>()
  const error = ref('')
  const ready = computed(() => !!profile.value && databases.value.includes(database.value))
  let pending: AbortController | undefined

  function cancel() {
    pending?.abort()
    pending = undefined
    progress.value = undefined
  }
  function reset() {
    cancel()
    result.value = summary.value = undefined
    selected.value = error.value = updated.value = ''
  }
  watch([connection, database, ready, () => w.revision], reset, { flush: 'sync' })
  onDeactivated(cancel)
  onBeforeUnmount(cancel)

  async function start() {
    const p = profile.value
    if (!p || !ready.value || pending) return
    const target = { id: p.id, db: database.value, kind: p.kind }
    const controller = new AbortController()
    pending = controller
    progress.value = { stage: '读取数据库目录…', current: 0, total: 0 }
    error.value = ''
    try {
      const data = await scanDatabase(target, controller.signal, (stage, current, total) => {
        if (pending === controller) progress.value = { stage, current, total }
      })
      if (pending !== controller) return
      summary.value = data
      updated.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      const { nodes, edges } = data.graph
      result.value = nodes.length ? data.graph : undefined
      const linked = new Set(edges.flatMap(({ from, to }) => [from, to]))
      selected.value =
        nodes.find((n) => n.id === selected.value)?.id ??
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
      if (!ready.value || database.value !== request.db) {
        error.value = '原连接或数据库已不可用，请重新选择。'
        return
      }
      void start()
    },
    { immediate: true },
  )

  return reactive({
    available,
    connection,
    database,
    databases,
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
