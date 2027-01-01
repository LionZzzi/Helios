import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { message } from '../api'
import { profiles, w } from '../work'
import { enrich, type Supplement } from './enrich'
import type { DiagramEdge, DiagramNode, LineageDialect, LineageResult } from './model'

export function useLineage() {
  const objectMode = ref(false)
  const definitions = ref(false)
  // Only editable text and its static result can outlive a connection.
  type Draft = {
    id: number
    name: string
    sql: string
    dialect: LineageDialect
    dirty: boolean
    result?: LineageResult
    selected: string
  }
  const saved = shallowRef<Draft[]>([])
  const draftId = ref(1)
  const draftName = ref('我的 SQL 草稿')
  const dirty = ref(false)
  let nextId = 1
  const sql = ref('')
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
  let supplementAfterParse = false

  function resetCatalog() {
    // Changing the target while the worker is running also cancels the pending tree lookup.
    supplementAfterParse = false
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
  function analyzeSql(fromTree = false) {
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
    supplementAfterParse = fromTree
    function finish(data?: LineageResult, reason = '') {
      if (job !== worker) return
      const source =
        supplementAfterParse && data?.nodes.find((n) => n.kind === 'table' || n.kind === 'view')
      invalidate()
      result.value = data
      if (data) selected.value = source ? source.id : output(data)
      error.value = reason
      if (source) void supplementFromDatabase(definitions.value ? source : undefined)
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
    if (profile.value && !sql.value.trim() && !result.value) dialect.value = profile.value.kind
    database.value =
      [preferredDb, profile.value?.database, databases.value[0]].find(
        (db) => db && databases.value.includes(db),
      ) || ''
    schema.value = preferredSchema || 'public'
  }
  // Preselecting a live session alone never requests catalog data.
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
  const drafts = computed(() =>
    [...saved.value, { id: draftId.value, name: draftName.value }].sort((a, b) => a.id - b.id),
  )
  watch(
    [dirty, saved],
    () => {
      w.lineageDirty = dirty.value || saved.value.some((d) => d.dirty)
      w.lineageDraftDirty = dirty.value
    },
    { flush: 'sync' },
  )
  function activate(draft: Draft) {
    if (draft.id === draftId.value) return
    const old = {
      id: draftId.value,
      name: draftName.value,
      sql: sql.value,
      dialect: dialect.value,
      dirty: dirty.value,
      selected: selected.value,
      result: objectMode.value ? undefined : result.value,
    }
    saved.value = [...saved.value.filter((d) => d.id !== draft.id), old]
    invalidate()
    draftId.value = draft.id
    draftName.value = draft.name
    sql.value = draft.sql
    dialect.value = draft.dialect
    dirty.value = draft.dirty
    result.value = draft.result
    selected.value = draft.selected
  }
  function openDraft(id: number) {
    const draft = saved.value.find((d) => d.id === id)
    if (draft) activate(draft)
  }
  function newDraft(text = '', title = '') {
    const id = ++nextId
    activate({
      id,
      name: title ? title + ' · 草稿 ' + id : 'SQL 草稿 ' + id,
      sql: text,
      dialect: profile.value?.kind ?? dialect.value,
      dirty: !!text,
      selected: '',
    })
    if (text) analyzeSql()
  }
  watch(
    () => w.lineageInput,
    (input) => {
      if (!input) return
      const { source } = input
      draftName.value = 'SQL 草稿 ' + draftId.value
      sql.value = source.mode === 'dependencies' ? '' : source.sql
      dialect.value = input.dialect
      if (w.online.has(input.id)) setConnection(input.id, input.db, input.schema)
      dirty.value = false
      w.lineageInput = null
      // Never follow a fallback connection or database if the tree target disappeared.
      const sameTarget = profile.value?.id === input.id && database.value === input.db
      if (source.mode === 'dependencies') {
        invalidate()
        objectMode.value = true
        selected.value = 'root'
        result.value = {
          nodes: [{ id: 'root', kind: 'table', ...source.object, fields: [] }],
          edges: [],
          warnings: [],
        }
        if (sameTarget) void supplementFromDatabase()
        else catalogError.value = '原连接或数据库已不可用，请重新选择。'
      } else {
        if (source.mode === 'upstream') definitions.value = source.definitions
        analyzeSql(source.mode === 'upstream' && sameTarget)
      }
    },
    { immediate: true },
  )

  function clearInput() {
    invalidate()
    sql.value = ''
    dirty.value = false
  }
  async function supplementFromDatabase(treeView?: DiagramNode) {
    const active = profile.value
    if (!active || !database.value || !result.value || !physical.value) return
    resetCatalog()
    const controller = new AbortController()
    request = controller
    loading.value = true
    const target = { id: active.id, db: database.value, schema: schema.value.trim(), kind: active.kind }
    try {
      const { input, ...enriched } = await enrich(result.value, target, controller.signal, {
        definitions: definitions.value || objectMode.value,
        downstream: objectMode.value ? 'root' : undefined,
        treeView,
      })
      if (controller.signal.aborted) return
      if (input) {
        sql.value = input.sql
        result.value = input.result
        selected.value = input.selected
      }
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
    dirty.value = false
  }
  onBeforeUnmount(invalidate)
  return {
    sql,
    dirty,
    drafts,
    draftId,
    openDraft,
    newDraft,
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
    analyze: () => analyzeSql(),
    clearInput,
    supplementFromDatabase: () => supplementFromDatabase(),
    resetCatalog,
  }
}
