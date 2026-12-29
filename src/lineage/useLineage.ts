import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { message } from '../api'
import { demoId } from '../types'
import { profiles, sample, start, w } from '../work'
import { enrich, type Supplement } from './enrich'
import type { DiagramEdge, DiagramNode, LineageDialect, LineageResult } from './model'

export const sampleSql = `WITH sales AS (
  SELECT customer_id,
         SUM(amount) AS total
  FROM paid_orders
  GROUP BY customer_id
)
SELECT c.city,
       SUM(s.total) AS revenue
FROM sales AS s
JOIN customers AS c
  ON c.id = s.customer_id
GROUP BY c.city;`

export function useLineage() {
  const objectMode = ref(false)
  const definitions = ref(false)
  const sql = ref(sampleSql)
  const dialect = ref<LineageDialect>('mysql')
  const result = shallowRef<LineageResult>()
  const supplement = shallowRef<Supplement>()
  const showSupplement = ref(false)
  const parsing = ref(false)
  const loading = ref(false)
  const error = ref('')
  const catalogError = ref('')
  const selected = ref('')
  const available = computed(() => profiles.value.filter((p) => w.online.has(p.id)))
  const connection = ref('')
  const profile = computed(() => available.value.find((p) => p.id === connection.value))
  const databases = computed(() => w.databases[connection.value] ?? [])
  const database = ref('')
  const schema = ref('public')
  const graph = computed(() => (showSupplement.value ? supplement.value : result.value))
  const nodes = computed<DiagramNode[]>(() => graph.value?.nodes ?? [])
  const edges = computed<DiagramEdge[]>(() => graph.value?.edges ?? [])
  const current = computed(() => nodes.value.find((n) => n.id === selected.value))
  const physical = computed(() => result.value?.nodes.some((n) => n.kind === 'table' || n.kind === 'view'))
  const matched = computed(() => supplement.value?.nodes.filter((n) => n.metadata).length ?? 0)
  let job: Worker | undefined
  let timer: number | undefined
  let request: AbortController | undefined

  function resetCatalog() {
    request?.abort()
    request = undefined
    loading.value = false
    showSupplement.value = false
    supplement.value = undefined
    catalogError.value = ''
  }
  function invalidate() {
    objectMode.value = false
    job?.terminate()
    clearTimeout(timer)
    job = undefined
    parsing.value = false
    result.value = undefined
    error.value = ''
    selected.value = ''
    resetCatalog()
  }
  watch([sql, dialect], invalidate, { flush: 'sync' })
  watch([connection, database, schema, () => w.revision], resetCatalog, { flush: 'sync' })
  watch(showSupplement, () => {
    if (!current.value && result.value) selected.value = output(result.value)
  })
  function output(data: LineageResult) {
    const last = [...data.nodes].reverse()
    return (
      last.find((n) => n.kind === 'result')?.id ||
      last.find((n) => !data.edges.some((e) => e.from === n.id))?.id ||
      data.nodes[0]?.id ||
      ''
    )
  }
  function analyze() {
    invalidate()
    if (!sql.value.trim()) return
    if (sql.value.length > 250000) {
      error.value = 'SQL 超过 25 万字符，请分段分析。'
      return
    }
    parsing.value = true
    let worker: Worker
    try {
      worker = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      error.value = '无法启动本地解析器，请重试。'
      parsing.value = false
      return
    }
    job = worker
    function finish(data?: LineageResult, reason = '') {
      if (job !== worker) return
      invalidate()
      result.value = data
      if (data) selected.value = output(data)
      error.value = reason
    }
    worker.onmessage = ({ data }) => finish(data.result, data.error)
    worker.onerror = (e) => {
      e.preventDefault()
      finish(undefined, '本地解析器加载失败，请重试。')
    }
    timer = window.setTimeout(() => finish(undefined, '解析超时，请缩短 SQL 后重试。'), 8000)
    worker.postMessage({ sql: sql.value, dialect: dialect.value })
  }

  function setConnection(id: string, preferredDb = '', preferredSchema = '') {
    connection.value = id
    database.value =
      [preferredDb, profile.value?.database, databases.value[0]].find(
        (db) => db && databases.value.includes(db),
      ) || ''
    schema.value = preferredSchema || 'public'
  }
  // Preselecting a live session is local only. No catalog call until the user requests one.
  watch(
    available,
    (list) => {
      if (!profile.value) {
        const chosen = list.find((p) => p.id === w.chosen)
        setConnection(chosen?.id ?? list[0]?.id ?? '', chosen ? w.db : '', chosen ? w.schema : '')
      }
    },
    { immediate: true, flush: 'sync' },
  )
  watch(databases, (names) => {
    if (!names.includes(database.value)) database.value = names[0] ?? ''
  })
  watch(
    () => w.lineageInput,
    (input) => {
      if (!input) return
      sql.value = input.sql
      dialect.value = input.dialect
      if (w.online.has(input.id)) setConnection(input.id, input.db, input.schema)
      w.lineageDirty = false
      w.lineageInput = null
      if (input.object) {
        invalidate()
        objectMode.value = true
        selected.value = 'root'
        result.value = {
          nodes: [{ id: 'root', kind: 'table', ...input.object, fields: [] }],
          edges: [],
          warnings: [],
        }
        void supplementFromDatabase()
      } else analyze()
    },
    { immediate: true },
  )
  if (!objectMode.value && !parsing.value && !error.value) analyze()

  async function enableDemo() {
    catalogError.value = ''
    try {
      if (!w.online.has(demoId)) await start(sample)
      if (w.online.has(demoId)) setConnection(demoId)
    } catch (e) {
      catalogError.value = message(e)
    }
  }
  async function supplementFromDatabase() {
    const active = profile.value
    if (!active || !database.value || !result.value || !physical.value) return
    resetCatalog()
    const controller = new AbortController()
    request = controller
    loading.value = true
    const target = { id: active.id, db: database.value, schema: schema.value.trim(), kind: active.kind }
    try {
      const enriched = await enrich(result.value, target, controller.signal, {
        definitions: definitions.value || objectMode.value,
        downstream: objectMode.value ? 'root' : undefined,
      })
      if (controller.signal.aborted) return
      supplement.value = enriched
      showSupplement.value = true
    } catch (e) {
      if (!controller.signal.aborted) catalogError.value = message(e)
    } finally {
      if (request === controller) loading.value = false
    }
  }
  function loadRuns(data: LineageResult) {
    sql.value = ''
    invalidate()
    result.value = data
    selected.value = data.nodes.find((n) => n.kind === 'job')!.id
    w.lineageDirty = false
  }
  onBeforeUnmount(invalidate)
  return {
    sql,
    objectMode,
    definitions,
    loadRuns,
    dialect,
    result,
    supplement,
    showSupplement,
    parsing,
    loading,
    error,
    catalogError,
    selected,
    available,
    connection,
    setConnection,
    profile,
    databases,
    database,
    schema,
    nodes,
    edges,
    current,
    physical,
    matched,
    analyze,
    enableDemo,
    supplementFromDatabase,
    resetCatalog,
  }
}
