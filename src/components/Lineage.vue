<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  Table2,
  Plus,
  Maximize2,
  Minimize2,
  ArrowDownUp,
  ArrowLeftRight,
  Eye,
  EyeOff,
  ChevronsDownUp,
  FolderOpen,
  Filter,
  Columns3,
  Network,
  FileCode2,
  Eraser,
  LoaderCircle,
  ChevronDown,
  Database,
  CircleAlert,
  ArrowRight,
  ShieldCheck,
  Layers,
  RefreshCw,
  ChevronsLeft,
  ChevronsRight,
  PanelRightOpen,
  Info,
  Unplug,
} from '@lucide/vue'
import { openSql, message } from '../api'
import { ask, w, notify } from '../work'
import type { useLineage } from '../lineage/useLineage'
import {
  labelModes,
  objectName,
  type LabelMode,
  type SqlRange,
  type LineageResult,
  type DiagramNode,
  type DiagramEdge,
} from '../lineage/model'
import { objectPositions, atPosition } from '../lineage/source'
import { fieldGraph, type FieldRow } from '../lineage/fields'
import { useFieldNavigation } from '../lineage/navigation'
import SidePanel from './SidePanel.vue'
import LineageEditor from './LineageEditor.vue'
import LineageDetails from './LineageDetails.vue'
import LineageGraph from './LineageGraph.vue'
import FieldNavigationBar from './FieldNavigationBar.vue'
import DatabaseGraphPanel from './DatabaseGraphPanel.vue'
import type { useDatabaseGraph } from '../lineage/useDatabaseGraph'
import LineageFiles from './LineageFiles.vue'
import FieldSearch from './FieldSearch.vue'

const { databaseMode, analysis, scan } = defineProps<{
  databaseMode: boolean
  analysis: ReturnType<typeof useLineage>
  scan: ReturnType<typeof useDatabaseGraph>
}>()
const {
  sql,
  definitions,
  loadRuns,
  dialect,
  parsing,
  error,
  catalogError,
  available,
  connection,
  profile,
  database,
  schema,
  matched,
  analyze,
  clearInput,
  supplementFromDatabase,
  resetCatalog,
  dirty,
  drafts,
  draftId,
} = analysis
const result = computed<LineageResult | undefined>(() =>
  databaseMode
    ? scan.summary?.graph.nodes.length
      ? scan.summary.graph
      : undefined
    : analysis.result.value,
)
const supplement = computed(() => (databaseMode ? undefined : analysis.supplement.value))
const loading = computed(() => !databaseMode && analysis.loading.value)
const physical = computed(() => !databaseMode && analysis.physical.value)
const objectMode = computed(() => !databaseMode && analysis.objectMode.value)
const showSupplement = computed({
  get: () => !databaseMode && analysis.showSupplement.value,
  set: (v) => (analysis.showSupplement.value = v),
})
const nodes = computed<DiagramNode[]>(() =>
  databaseMode ? (scan.summary?.graph.nodes ?? []) : analysis.nodes.value,
)
const edges = computed<DiagramEdge[]>(() =>
  databaseMode ? (scan.summary?.graph.edges ?? []) : analysis.edges.value,
)
const selected = computed({
  get: () => (databaseMode ? scan.selected : analysis.selected.value),
  set: (id) => {
    if (databaseMode) scan.selected = id
    else analysis.selected.value = id
  },
})
const current = computed(() => nodes.value.find((n) => n.id === selected.value))
const sourcePanel = ref<InstanceType<typeof DatabaseGraphPanel>>()
const recent = computed(() =>
  scan.recent.flatMap((id) => scan.summary?.graph.nodes.find((n) => n.id === id) ?? []),
)
const emit = defineEmits<{ choose: [database: boolean, id: string]; editing: [] }>()
function switchSource(value: string) {
  if (value.startsWith('draft:')) {
    analysis.openDraft(Number(value.slice(6)))
    emit('editing')
  } else {
    emit('choose', true, value)
  }
}
function createDraft(text = '', title = '') {
  analysis.newDraft(text, title)
  emit('editing')
}
const arrange = ref(true)
const reorderRows = computed(() => databaseMode && arrange.value)
const editorWidth = ref(334)
const editorOpen = ref(true)
const detailsWidth = ref(352)
const compactWindow = window.matchMedia('(max-width: 1199px)')
const narrow = ref(compactWindow.matches)
const dockedOpen = ref(true)
const drawerOpen = ref(false)
const detailsOpen = computed(() => (narrow.value ? drawerOpen.value : dockedOpen.value))
const showDetailsButton = ref<HTMLButtonElement>()
const details = ref<InstanceType<typeof LineageDetails>>()
function changeLayout() {
  narrow.value = compactWindow.matches
  drawerOpen.value = false
}
compactWindow.addEventListener('change', changeLayout)
onBeforeUnmount(() => compactWindow.removeEventListener('change', changeLayout))
async function toggleDetails(open: boolean) {
  if (narrow.value) drawerOpen.value = open
  else dockedOpen.value = open
  await nextTick()
  if (open) details.value?.focus()
  else showDetailsButton.value?.focus()
}
const editor = ref<InstanceType<typeof LineageEditor>>()
const focus = ref(false)
const vertical = ref(false)
const conditions = ref(false)
const depth = ref(-1)
const hovered = shallowRef<FieldRow>()
const preview = shallowRef<FieldRow>()
const runtime = computed(() => nodes.value.some((n) => n.kind === 'job'))
async function runImport(data: LineageResult) {
  if (dirty.value && !(await ask('导入运行事件？', '当前面板的 SQL 将被替换。', '导入'))) return
  fieldMode.value = false
  loadRuns(data)
}
const scanLabel = computed(() => [database.value, scan.schema].filter(Boolean).join(' / '))
const scope = computed(() =>
  databaseMode
    ? ['数据库扫描', profile.value?.name, scanLabel.value].filter(Boolean).join(' · ')
    : runtime.value
      ? '本地运行事件 · 按数据集合并'
      : objectMode.value
        ? showSupplement.value
          ? '当前库 · 可见视图'
          : '对象 · 尚未检查下游'
        : showSupplement.value
          ? '当前脚本与可见上游'
          : '当前脚本',
)
async function appendSql() {
  try {
    const file = await openSql()
    if (!file) return
    const header = '-- 文件 ' + file.name.replace(/[\r\n]/g, ' ') + '\n'
    sql.value = (!sql.value.trim() ? '' : sql.value + '\n;\n') + header + file.sql
    dirty.value = true
    analyze()
  } catch (e) {
    notify(message(e), true)
  }
}
function locate(range: SqlRange) {
  drawerOpen.value = false
  focus.value = false
  editorOpen.value = true
  const from =
    range.from < 0
      ? sql.value
          .split('\n')
          .slice(0, range.line - 1)
          .reduce((n, line) => n + line.length + 1, 0)
      : range.from
  const to =
    range.to < 0
      ? sql.value.indexOf('\n', from) < 0
        ? sql.value.length
        : sql.value.indexOf('\n', from)
      : range.to
  nextTick(() => editor.value?.mark({ ...range, from, to }))
}

const fieldMode = ref(false)
const labelMode = ref<LabelMode>('both')
// Details also need the confirmed column mappings in an enriched table view.
const fieldData = computed(() => (result.value ? fieldGraph(nodes.value, conditions.value) : undefined))
const fields = computed(() => (fieldMode.value ? fieldData.value : undefined))
const nav = useFieldNavigation(fields, selected)
const ctes = computed(() => nodes.value.filter((n) => n.kind === 'cte'))
const revealed = ref(new Set<string>())
const hiddenCtes = computed(
  () =>
    new Set(w.lineageHideCtes ? ctes.value.filter((n) => !revealed.value.has(n.id)).map((n) => n.id) : []),
)
const cteAction = computed(() => (hiddenCtes.value.size ? '展开 CTE' : '隐藏 CTE'))
function setCtesHidden(hide: boolean) {
  w.lineageHideCtes = hide
  revealed.value.clear()
  const hidden = hiddenCtes.value
  if (!hidden.has(selected.value)) return
  // Keep the current field path if possible. A hidden object cannot be the
  // center of a depth-limited view.
  const visible = (row: FieldRow) => !hidden.has(row.nodeId)
  const at = nav.active ? nav.path.indexOf(nav.active) : -1
  const row = nav.path.slice(at + 1).find(visible) ?? nav.path.slice(0, at).reverse().find(visible)
  if (row) return nav.select(row.nodeId, row)
  const queue = new Set([selected.value])
  for (const id of queue) {
    if (!hidden.has(id)) return nav.select(id)
    for (const edge of edges.value) if (edge.from === id) queue.add(edge.to)
  }
  const fallback = nodes.value.find((n) => !hidden.has(n.id))
  if (fallback) nav.select(fallback.id)
}
function revealCtes(ids: string[]) {
  for (const id of ids) revealed.value.add(id)
}
// Following a direct source, search result or breadcrumb reveals just that CTE.
watch(selected, (id) => {
  if (hiddenCtes.value.has(id)) revealed.value.add(id)
})
const objectRanges = computed(() =>
  !databaseMode && result.value && !runtime.value
    ? objectPositions(sql.value, dialect.value, nodes.value)
    : [],
)
const mark = computed(
  () =>
    (hovered.value ?? nav.active)?.ranges?.[0] ??
    (!nav.active ? objectRanges.value.find((r) => r.nodeId === selected.value) : undefined),
)
const index = computed(() =>
  [...(fieldData.value?.rows.values() ?? [])]
    .flatMap((rows) =>
      rows.flatMap((row) =>
        [...(row.ranges ?? []), ...(row.references ?? [])].map((range) => ({ range, row })),
      ),
    )
    .sort((a, b) => a.range.to - a.range.from - (b.range.to - b.range.from)),
)
function atOffset(pos?: number) {
  if (pos === undefined) return
  return index.value.find(({ range }) => range.from <= pos && pos < range.to)?.row
}
function fromEditor(pos: number) {
  const row = atOffset(pos)
  if (!row) {
    const object = atPosition(objectRanges.value, pos)
    if (object) pick(object.nodeId)
    return
  }
  fieldMode.value = true
  nextTick(() => nav.select(row.nodeId, row))
}
function pick(id: string, row?: FieldRow) {
  drawerOpen.value = false
  if (row && !fieldMode.value) {
    fieldMode.value = true
    nextTick(() => nav.select(id, row))
  } else nav.select(id, row)
}
function openEditor() {
  editorOpen.value = true
  focus.value = false
  drawerOpen.value = false
}
function choose(id: string, column?: string) {
  openEditor()
  pick(id, column ? fieldData.value?.find(id, column) : undefined)
  if (databaseMode) sourcePanel.value?.reset()
}
function selectNode(id: string, row?: FieldRow) {
  if (databaseMode) {
    sourcePanel.value?.reset()
    if (!focus.value) editorOpen.value = true
  }
  nav.select(id, row)
}
function focusEditor() {
  openEditor()
  nextTick(() => editor.value?.focus())
}
defineExpose({ choose, openEditor, focusEditor })
function edge(id: string, row: FieldRow | undefined, from: string, source?: FieldRow) {
  pick(id, row)
  if (databaseMode) {
    openEditor()
    nextTick(() => sourcePanel.value?.edge(from, source?.name, row?.name))
    return
  }
  const range =
    row?.ranges?.[0] ??
    objectRanges.value.find((r) => r.nodeId === from) ??
    nodes.value.find((n) => n.id === id)?.fields.find((f) => f.ranges?.length)?.ranges?.[0]
  if (range) locate(range)
}
watch(fieldData, () => {
  hovered.value = undefined
  preview.value = undefined
})
watch(result, () => {
  revealed.value.clear()
  drawerOpen.value = false
  focus.value = false
  depth.value = -1
})
const finder = ref<InstanceType<typeof FieldSearch>>()
function followSource(id: string, column: string) {
  pick(id, fieldData.value?.find(id, column))
}
const issues = computed(() => supplement.value?.nodes.filter((n) => n.issue) ?? [])
const emptyFieldHint = computed(() => {
  if (loading.value) return '正在读取字段和视图依赖…'
  if (fields.value?.links.length || !physical.value) return
  const wildcard = nodes.value.some((n) =>
    n.fields.some((f) => f.name === '*' && f.sources.length === 1 && f.sources[0].column === '*'),
  )
  if (!wildcard) return
  if (showSupplement.value) return issues.value.length ? '未能展开 *，请检查对象和读取权限' : undefined
  if (supplement.value) return '点击「显示补充」查看 * 对应的字段'
  return profile.value ? '点击「补充元数据」展开 * 对应的字段' : '连接数据库并补充元数据后可展开 *'
})
const relationCount = computed(() => {
  if (!fields.value) return edges.value.length + ' 条关系'
  const uncertain = fields.value.links.filter((e) => e.unverified).length
  return (
    fields.value.links.length -
    uncertain +
    ' 条字段关系' +
    (uncertain ? ' · ' + uncertain + ' 条未核实' : '')
  )
})
const mismatches = computed(() =>
  [...(fieldData.value?.rows.values() ?? [])].flat().filter((r) => r.issue === '目录未匹配'),
)
const catalogFailure = computed(() => catalogError.value || (matched.value ? '' : issues.value[0]?.issue))
const catalogOpen = ref(w.lineageCatalogOpen)
// Reveal failed lookups without saving that automatic expansion as a preference.
watch(
  [catalogFailure, supplement, result],
  ([failure, data, analysis]) => {
    if (failure) catalogOpen.value = true
    else if (data || !analysis) catalogOpen.value = w.lineageCatalogOpen
  },
  { immediate: true },
)
function toggleCatalog() {
  catalogOpen.value = !catalogOpen.value
  w.lineageCatalogOpen = catalogOpen.value
}
const catalogAction = computed(() => {
  if (loading.value) return '停止补充'
  if (objectMode.value) return '刷新视图依赖'
  return supplement.value ? '刷新元数据' : '补充元数据'
})
function runCatalogAction() {
  if (loading.value) resetCatalog()
  else void supplementFromDatabase()
}
const catalogSummary = computed(() => {
  if (catalogFailure.value) return '补充失败'
  if (!supplement.value) return database.value || '没有可用数据库'
  if (!catalogOpen.value) {
    if (issues.value.length) return `已匹配 ${matched.value} · 未匹配 ${issues.value.length}`
    if (mismatches.value.length) return `${mismatches.value.length} 个字段未匹配`
  }
  return [
    `已匹配 ${matched.value} 个对象`,
    issues.value.length && `${issues.value.length} 个未匹配`,
    mismatches.value.length && `${mismatches.value.length} 个字段未匹配`,
  ]
    .filter(Boolean)
    .join(' · ')
})
const catalogTarget = computed(() =>
  [
    profile.value?.name,
    database.value,
    profile.value?.kind === 'postgres' ? schema.value.trim() || 'public' : '',
  ]
    .filter(Boolean)
    .join(' / '),
)
const notes = computed(() => [
  ...(fieldData.value?.clipped ? ['条件连线过多，仅绘制前 4000 条，影响分析仍可查看其余条件'] : []),
  ...mismatches.value.map((row) => '目录未匹配 · ' + fieldData.value!.label(row) + '，仅保留 SQL 引用'),
  ...(result.value?.warnings ?? (databaseMode ? scan.summary?.graph.warnings : undefined) ?? []).map(
    (text) => (databaseMode ? '' : runtime.value ? '运行事件 · ' : 'SQL 静态 · ') + text,
  ),
  ...(showSupplement.value
    ? [
        ...(supplement.value?.warnings ?? []),
        ...issues.value.map((n) => objectName(n) + ' · ' + n.issue),
      ].map((text) => '数据库补充 · ' + text)
    : []),
])
function manageConnections() {
  w.sidebar = true
  w.module = 'database'
}
</script>

<template>
  <section
    class="lineage"
    :class="{ columns: !narrow && current && editorOpen && detailsOpen }"
    :aria-label="databaseMode ? '数据库血缘图谱' : '血缘工作区'"
  >
    <SidePanel
      :open="editorOpen && !focus"
      :inert="drawerOpen"
      id="lineage-input"
      class="input-side"
      label="SQL 输入"
      v-model="editorWidth"
    >
      <aside aria-label="分析设置">
        <div class="bar side-head input-head">
          <FileCode2 class="blue" />
          <strong>SQL</strong>
          <span class="grow" />
          <button class="icon" title="新建 SQL 草稿" @click="createDraft()"><Plus /></button>
          <small v-if="databaseMode">只读</small>
          <div v-else-if="!runtime && !objectMode" class="drop dialect">
            <select aria-label="SQL 方言" v-model="dialect">
              <option value="mysql">MySQL</option>
              <option value="postgres">PostgreSQL</option>
            </select>
            <ChevronDown />
          </div>
          <button class="icon" title="收起 SQL 面板" @click="editorOpen = false"><ChevronsLeft /></button>
        </div>
        <div class="source-select">
          <div class="drop">
            <select
              aria-label="SQL 来源"
              :value="databaseMode ? selected : 'draft:' + draftId"
              @change="switchSource(($event.target as HTMLSelectElement).value)"
            >
              <optgroup label="SQL 草稿">
                <option v-for="draft in drafts" :key="draft.id" :value="'draft:' + draft.id">
                  {{ draft.name }}
                </option>
              </optgroup>
              <optgroup v-if="recent.length" label="最近查看">
                <option v-for="node in recent" :key="node.id" :value="node.id">
                  {{ objectName(node) }}
                </option>
              </optgroup>
              <option v-if="databaseMode && !current" value="" disabled>
                {{ scan.progress ? '正在扫描…' : '扫描结果' }}
              </option>
            </select>
            <ChevronDown />
          </div>
        </div>
        <DatabaseGraphPanel
          v-if="databaseMode"
          ref="sourcePanel"
          :scan
          :node="current"
          :row="nav.active"
          :field-mode
          v-model:arrange="arrange"
          @pick="pick($event.id, $event.column ? fieldData?.find($event.id, $event.column) : undefined)"
          @edit="createDraft"
        />
        <template v-else>
          <div v-if="runtime" class="object-mode">
            <strong>OpenLineage · {{ nodes.filter((n) => n.kind === 'job').length }} 次运行</strong>
            <p>仅展示本次导入的运行记录，按命名空间和数据集名称汇总。选择作业查看运行时间。</p>
            <button class="link" @click="clearInput">返回 SQL 编辑器</button>
          </div>
          <div v-else-if="objectMode" class="object-mode">
            <Database />
            <strong>{{ nodes[0] && objectName(nodes[0]) }}</strong>
            <p>查询可见的上下游视图，按可读定义核对列映射。未检查外部任务和报表。</p>
            <button class="link" @click="clearInput">返回 SQL 编辑器</button>
          </div>
          <LineageEditor
            v-else
            :key="draftId"
            ref="editor"
            :highlight="mark"
            @locate="fromEditor"
            @preview="preview = atOffset($event)"
            v-model="sql"
            :dialect
            @analyze="analyze"
            @edit="dirty = !!sql.trim()"
          />
          <div v-if="!objectMode && !runtime" class="actions">
            <button
              class="icon"
              aria-label="导入 SQL"
              title="导入 SQL（追加文件并分析）"
              @click="appendSql"
            >
              <FolderOpen />
            </button>
            <button
              class="icon"
              title="清空 SQL"
              aria-label="清空 SQL"
              :disabled="!sql"
              @click="clearInput"
            >
              <Eraser />
            </button>
            <span class="grow" />
            <button
              class="btn primary analyze"
              aria-label="静态分析"
              aria-keyshortcuts="Meta+Enter Control+Enter"
              :disabled="!sql.trim() || parsing"
              @click="analyze"
            >
              <LoaderCircle v-if="parsing" class="spin" />
              <Network v-else />
              静态分析
              <kbd>⌘↵</kbd>
            </button>
          </div>
          <div v-if="!runtime && !objectMode" class="privacy">
            <ShieldCheck />
            本地解析，不执行 SQL
          </div>
          <div v-if="!runtime" class="catalog" :class="{ expanded: available.length && catalogOpen }">
            <div
              v-if="!available.length"
              class="line offline"
              title="连接后可补充表和字段备注、字段类型、主键及视图上游"
            >
              <Database class="sub" />
              <strong>数据库补充</strong>
              <small>未连接</small>
            </div>
            <button
              v-else
              class="catalog-toggle"
              aria-label="数据库补充"
              :aria-expanded="catalogOpen"
              aria-controls="lineage-catalog-options"
              :aria-describedby="!catalogOpen ? 'lineage-catalog-summary' : undefined"
              :title="catalogTarget + ' · 只读取元数据，不读取数据行'"
              @click="toggleCatalog"
            >
              <Database class="green" />
              <strong>数据库补充</strong>
              <small
                v-if="!catalogOpen"
                id="lineage-catalog-summary"
                role="status"
                class="name"
                :class="{
                  danger: catalogFailure,
                  amber: !catalogFailure && (issues.length || mismatches.length),
                }"
              >
                {{ catalogSummary }}
              </small>
              <ChevronDown class="chev" />
            </button>
            <button v-if="!available.length || catalogOpen" class="link" @click="manageConnections">
              管理连接
              <ArrowRight />
            </button>
            <span v-if="catalogFailure && !available.length" role="alert" class="danger">
              {{ catalogFailure }}
            </span>
            <template v-if="available.length">
              <button
                v-if="!catalogOpen && physical"
                :class="supplement ? 'icon' : 'link'"
                :aria-label="catalogAction"
                :title="catalogAction + ' · ' + catalogTarget"
                :disabled="!database"
                @click="runCatalogAction"
              >
                <LoaderCircle v-if="loading" class="spin" />
                <RefreshCw v-else-if="supplement" />
                <span v-if="!supplement">{{ catalogAction }}</span>
              </button>
              <div
                id="lineage-catalog-options"
                class="catalog-options"
                :inert="!catalogOpen"
                :aria-hidden="!catalogOpen"
              >
                <div>
                  <span v-if="catalogFailure" role="alert" class="danger">{{ catalogFailure }}</span>
                  <label v-if="profile?.kind === 'postgres'" class="line">
                    默认模式
                    <input
                      type="text"
                      v-model="schema"
                      placeholder="public"
                      aria-label="默认模式"
                      title="未指定模式的对象按此模式查找"
                    />
                  </label>
                  <label
                    v-if="!objectMode"
                    class="definitions"
                    title="补充元数据时读取可见视图的定义并在本地解析"
                  >
                    <input
                      type="checkbox"
                      v-model="definitions"
                      :disabled="loading"
                      @change="resetCatalog"
                    />
                    解析视图定义
                  </label>
                  <button
                    class="btn"
                    :aria-label="catalogAction"
                    :title="catalogAction + ' · ' + catalogTarget"
                    :disabled="!database || !physical"
                    @click="runCatalogAction"
                  >
                    <LoaderCircle v-if="loading" class="spin" />
                    <RefreshCw v-else-if="supplement" />
                    <Layers v-else />
                    {{ catalogAction }}
                  </button>
                  <template v-if="!catalogFailure">
                    <small v-if="supplement" role="status">{{ catalogSummary }}</small>
                    <small v-else-if="result && !physical">SQL 未引用可查询的表或视图。</small>
                    <small v-else>只读取字段、备注和视图依赖，不读取数据行。</small>
                  </template>
                </div>
              </div>
            </template>
          </div>
        </template>
      </aside>
    </SidePanel>
    <div class="workspace lineage-output" :inert="drawerOpen">
      <div class="bar graph-head" :class="{ enhanced: showSupplement || databaseMode }">
        <button v-if="!editorOpen && !focus" class="icon" title="展开 SQL 面板" @click="editorOpen = true">
          <ChevronsRight />
        </button>
        <div class="segments modes" role="group" aria-label="血缘层级">
          <button :class="{ on: !fieldMode }" :aria-pressed="!fieldMode" @click="fieldMode = false">
            <Table2 />
            表级血缘
          </button>
          <button :class="{ on: fieldMode }" :aria-pressed="fieldMode" @click="fieldMode = true">
            <Columns3 />
            字段血缘
          </button>
        </div>
        <small
          v-if="result && !loading"
          class="counts"
          :title="hiddenCtes.size ? '完整血缘 · ' + nodes.length + ' 个对象 · ' + relationCount : undefined"
        >
          <template v-if="nav.isolated && nav.trace">
            {{ nav.trace.rows.size }} 个字段 · {{ nav.trace.links.size }} 条字段关系
          </template>
          <template v-else-if="hiddenCtes.size">
            {{ nodes.length - hiddenCtes.size }} 个对象 · 已隐藏 {{ hiddenCtes.size }} 个 CTE
          </template>
          <template v-else>
            {{ nodes.length }} 个对象 ·
            {{ relationCount }}
          </template>
        </small>
        <span class="grow" />
        <template v-if="showSupplement || (databaseMode && result)">
          <div class="segments labels" role="group" aria-label="图谱标签">
            <button
              v-for="(label, mode) in labelModes"
              :key="mode"
              :class="{ on: labelMode === mode }"
              :aria-pressed="labelMode === mode"
              @click="labelMode = mode"
            >
              {{ label }}
            </button>
          </div>
          <div class="drop compact-labels">
            <select aria-label="图谱标签" v-model="labelMode">
              <option v-for="(label, mode) in labelModes" :key="mode" :value="mode">{{ label }}</option>
            </select>
            <ChevronDown />
          </div>
        </template>
        <div v-if="supplement && !objectMode" class="segments" role="group" aria-label="元数据显示">
          <button
            :class="{ on: !showSupplement }"
            :aria-pressed="!showSupplement"
            @click="showSupplement = false"
          >
            仅看静态
          </button>
          <button
            :class="{ on: showSupplement }"
            :aria-pressed="showSupplement"
            @click="showSupplement = true"
          >
            显示补充
          </button>
        </div>
        <div v-else-if="loading && !objectMode" class="static-key" role="status">
          <LoaderCircle class="spin" />
          正在补充元数据…
        </div>
        <div v-else-if="!objectMode && !runtime && !databaseMode" class="static-key">
          <Unplug />
          无需连接
        </div>
        <LineageFiles
          v-if="!databaseMode || result"
          :database-mode
          :nodes
          :edges
          :graph="fieldData"
          :field-mode
          :vertical
          :reorder-rows
          :scope
          @runs="runImport"
        />
        <button
          v-if="result"
          class="icon"
          :title="focus ? '退出专注模式' : '专注看图'"
          :aria-pressed="focus"
          @click="focus = !focus"
        >
          <Minimize2 v-if="focus" />
          <Maximize2 v-else />
        </button>
        <button
          v-if="current && !detailsOpen && !focus"
          ref="showDetailsButton"
          class="open-details"
          title="展开详情"
          aria-label="展开详情"
          aria-controls="lineage-details"
          @click="toggleDetails(true)"
        >
          <PanelRightOpen />
          <span>详情</span>
        </button>
      </div>
      <div v-if="result" class="legend" :class="{ navigating: fields }">
        <span v-if="databaseMode" class="catalog-key" :title="scope">
          <i />
          <span class="name database-label">{{ scanLabel }}</span>
        </span>
        <span v-else-if="!objectMode">
          <i />
          {{ runtime ? '运行事件' : 'SQL 静态' }}
        </span>
        <span v-if="objectMode && !showSupplement">{{ loading ? '检查视图依赖中…' : '尚未检查依赖' }}</span>
        <span v-if="showSupplement" class="catalog-key">
          <i />
          数据库补充
        </span>
        <button
          class="legend-control"
          v-if="fields"
          title="显示间接影响条件的连线"
          aria-label="影响条件"
          :aria-pressed="conditions"
          @click="conditions = !conditions"
        >
          <Filter />
          <b>影响条件</b>
        </button>
        <select v-model="depth" class="depth" aria-label="图谱层数" title="以选中节点为中心显示邻居">
          <option :value="-1">自动层级</option>
          <option :value="1">一层</option>
          <option :value="2">两层</option>
          <option :value="3">三层</option>
          <option :value="0">全部</option>
        </select>
        <button
          v-if="ctes.length"
          class="legend-control cte-toggle"
          :aria-label="cteAction"
          :aria-expanded="!hiddenCtes.size"
          :title="
            hiddenCtes.size
              ? '展开全部 CTE，当前隐藏 ' + hiddenCtes.size + ' 个'
              : '隐藏全部 CTE，保留上下游关系'
          "
          @click="setCtesHidden(!hiddenCtes.size)"
        >
          <Eye v-if="hiddenCtes.size" />
          <EyeOff v-else />
          {{ cteAction }}
        </button>
        <button
          v-if="revealed.size && hiddenCtes.size"
          class="icon legend-control"
          aria-label="重新隐藏 CTE"
          title="重新隐藏已展开的 CTE"
          @click="setCtesHidden(true)"
        >
          <ChevronsDownUp />
        </button>
        <button
          class="icon legend-control"
          :title="vertical ? '横向布局' : '纵向布局'"
          @click="vertical = !vertical"
        >
          <ArrowDownUp v-if="!vertical" />
          <ArrowLeftRight v-else />
        </button>
        <span v-if="showSupplement" class="name target">{{ catalogTarget }}</span>
        <FieldNavigationBar v-if="fields" :fields :nav :empty-hint="emptyFieldHint">
          <FieldSearch ref="finder" :fields :nodes @select="nav.select" />
        </FieldNavigationBar>
      </div>
      <div v-if="notes.length" class="notes">
        <details>
          <summary>
            <Info />
            <span>{{ notes.length }} 条提示</span>
            <span class="name">{{ notes[0] }}</span>
            <ChevronDown />
          </summary>
          <div class="messages">
            <div v-for="(note, i) in notes" :key="i">{{ note }}</div>
          </div>
        </details>
      </div>
      <LineageGraph
        v-if="result"
        :nodes
        :edges
        :current-database="databaseMode && profile?.kind === 'mysql' ? database : undefined"
        :hidden-ctes
        @reveal-ctes="revealCtes"
        :selected
        :field-data
        :reorder-rows
        :field-mode
        :depth
        :vertical
        :preview
        @depth="depth = $event"
        @preview="hovered = $event"
        @edge="edge"
        :label-mode
        :active-row="nav.active"
        :trace="nav.trace"
        :path="nav.path"
        :isolated="nav.isolated"
        @browse="finder?.open($event)"
        @select="selectNode"
        @jump="nav.jump"
      />
      <div class="empty" v-else-if="databaseMode" role="status">
        <template v-if="scan.progress">
          <LoaderCircle class="spin blue" />
          <strong>正在扫描 {{ scanLabel }}</strong>
          <span>{{ scan.progress.stage }}</span>
        </template>
        <template v-else-if="!available.length">
          <Database />
          <strong>连接数据库后查看血缘图谱</strong>
          <button class="link" @click="manageConnections">前往数据库连接</button>
        </template>
        <template v-else-if="scan.error || scan.schemaError">
          <CircleAlert class="amber" />
          <strong>{{ scan.schemaError ? '无法加载扫描范围' : '扫描未完成' }}</strong>
          <span>{{ scan.error || scan.schemaError }}</span>
        </template>
        <template v-else-if="scan.summary">
          <Network />
          <strong>未发现可展示的视图或过程依赖</strong>
          <span>请检查扫描范围内的对象和目录访问权限</span>
        </template>
        <template v-else>
          <Network />
          <strong>在顶部选择扫描范围，查看上下游关系</strong>
          <span>扫描可见视图、存储过程和关联表，结果仅在本次会话中显示。</span>
        </template>
      </div>
      <div class="empty" v-else-if="parsing">
        <LoaderCircle class="spin" />
        正在本地解析…
      </div>
      <div class="empty" role="alert" v-else-if="error">
        <CircleAlert class="amber" />
        <strong>无法解析 SQL</strong>
        <span>{{ error }}</span>
      </div>
      <div class="empty" v-else>
        <Network />
        <strong>{{ sql.trim() ? 'SQL 已更改，请重新分析' : '输入 SQL 查看血缘' }}</strong>
        <span>支持 SELECT、CTE、子查询和视图定义</span>
        <button v-if="!sql.trim()" class="link" @click="manageConnections">从连接树选择表或视图</button>
        <button v-else class="link" @click="analyze">重新分析</button>
      </div>
    </div>
    <Transition name="shade">
      <div v-if="drawerOpen" class="drawer-shade" @click="toggleDetails(false)" />
    </Transition>
    <SidePanel
      v-if="result && current"
      :open="detailsOpen && !focus"
      id="lineage-details"
      label="详情"
      class="details-side"
      :class="{ drawer: narrow }"
      right
      v-model="detailsWidth"
      @keydown.esc="drawerOpen && toggleDetails(false)"
    >
      <LineageDetails
        ref="details"
        :key="objectMode ? 1 : runtime ? 2 : 0"
        @close="toggleDetails(false)"
        :object-mode
        :scope
        :target="
          objectMode && profile ? { id: connection, db: database, kind: profile.kind, schema } : undefined
        "
        :reports="notes"
        :reorder-rows
        :field-data
        :statements="result.statements"
        @pick="pick"
        @locate="locate"
        :node="current"
        :rows="fieldData?.rows.get(current.id)"
        :hidden-ctes
        :nodes
        :edges
        :active-row="nav.active"
        :fields
        :trace="nav.trace"
        :root="nav.root"
        @inspect="nav.inspect"
        :related="nav.isolated ? nav.trace?.rows : undefined"
        :enhanced="showSupplement || databaseMode"
        :database-mode
        @select="followSource"
      />
    </SidePanel>
  </section>
</template>

<style scoped>
.lineage {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
  gap: var(--panel-gap);
  min-height: 0;
}
.lineage .input-side {
  --side-min: 272px;
  --side-max: 42vw;
}
.source-select {
  padding: 7px 11px;
  border-bottom: 1px solid var(--line);
}
.source-select select {
  font-weight: 500;
  background: var(--stripe);
  border-color: var(--line);
}
.input-head {
  gap: 8px;
}
.database-label {
  max-width: 128px;
}
.graph-head {
  height: 43px;
  padding-inline: 13px 14px;
  gap: 8px;
}
strong {
  font-size: 13px;
}
button,
select,
input {
  font-size: 12px;
}
.drop {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}
.drop svg {
  position: absolute;
  right: 7px;
  width: 13px;
  pointer-events: none;
  color: var(--sub);
}
.drop select {
  height: 29px;
  padding-inline: 10px 26px;
  overflow: hidden;
  text-overflow: ellipsis;
}
input {
  flex: 1;
  min-width: 0;
  height: 29px;
}
.dialect {
  flex: none;
}
.dialect select {
  background: var(--strip);
  border: 0;
  height: 25px;
  padding-left: 8px;
  border-radius: 5px;
}
.actions,
.privacy,
.legend,
.legend span,
.static-key,
.notes summary {
  display: flex;
  align-items: center;
  gap: 6px;
}
.actions {
  border-top: 1px solid var(--line);
  padding: 8px 12px 4px 7px;
  gap: 2px;
}
.actions .icon {
  width: 30px;
  height: 30px;
  color: var(--sub);
}
.actions .icon:hover:not(:disabled) {
  color: var(--fg);
}
.actions .icon svg {
  width: 16px;
  height: 16px;
}
.actions svg,
.catalog svg,
.static-key svg {
  width: 14px;
  height: 14px;
}
.analyze {
  min-height: 30px;
  padding: 5px 10px;
}
kbd {
  font: 11px var(--mono);
  opacity: 0.75;
  margin-left: 5px;
}
.privacy,
.static-key,
.legend {
  font-size: 12px;
  color: var(--sub);
}
.privacy {
  font-size: 11px;
  padding: 0 14px 8px;
}
.privacy svg,
.catalog .link svg {
  width: 13px;
  height: 13px;
}
.catalog {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 4px;
  padding: 6px 9px;
  background: var(--chrome);
  font-size: 12px;
  flex: none;
  overflow-wrap: anywhere;
  max-height: 54%;
  overflow: auto;
}
.catalog strong {
  font-size: 12px;
}
.catalog-toggle,
.offline {
  padding: 0 5px;
  min-width: 0;
  justify-content: flex-start;
  height: 26px;
}
.catalog-toggle[aria-expanded='true'] .chev {
  transform: rotate(180deg);
}
.catalog-toggle .amber {
  color: color-mix(in srgb, var(--amber) 70%, var(--fg));
}
.catalog .link {
  justify-self: end;
  padding: 0 4px;
  height: 26px;
  gap: 2px;
}
.catalog .icon {
  color: var(--sub);
}
.catalog-options {
  grid-column: 1 / -1;
  display: grid;
  grid-template-rows: 0fr;
  visibility: hidden;
  opacity: 0;
}
.expanded .catalog-options {
  grid-template-rows: 1fr;
  visibility: visible;
  opacity: 1;
}
.catalog-options > div {
  min-height: 0;
  overflow: clip;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px 4px;
}
.catalog-options > div > :first-child,
.catalog > .danger {
  margin-top: 8px;
}
.catalog-options > div > :last-child {
  margin-bottom: 6px;
}
.catalog-options .line,
.catalog:not(:has(.definitions)) .btn,
.catalog-options small,
.catalog .danger {
  grid-column: 1 / -1;
  margin-inline: 5px;
}
.catalog .btn {
  margin-right: 5px;
}
@media (prefers-reduced-motion: no-preference) {
  .catalog-options {
    transition:
      grid-template-rows var(--fold-motion),
      opacity var(--fold-motion),
      visibility var(--fold-motion);
  }
}
.lineage-output {
  container-type: inline-size;
}
.lineage .details-side {
  --side-min: 288px;
  --side-max: 42vw;
}
.drawer-shade {
  position: absolute;
  inset: 0;
  z-index: 7;
  background: #10131e26;
  border-radius: 8px;
}
.lineage .drawer {
  position: absolute;
  inset: 0 0 0 auto;
  z-index: 8;
  --side-max: 55vw;
  border-radius: 8px;
  box-shadow: var(--shadow);
}
@media (prefers-reduced-motion: no-preference) {
  .drawer {
    transition:
      transform var(--panel-motion),
      opacity var(--panel-motion),
      visibility 0s var(--hide-delay, 0s);
  }
  .drawer.closed {
    transform: translateX(28px);
  }
  .shade-enter-active,
  .shade-leave-active {
    transition: opacity var(--fold-motion);
  }
  .shade-enter-from,
  .shade-leave-to {
    opacity: 0;
    pointer-events: none;
  }
}
.columns .input-side,
.columns .details-side {
  /* Leave enough room for both sets of canvas controls. */
  --side-max: min(42vw, (100vw - var(--rail-width) - 5 * var(--panel-gap) - 424px) / 2);
}
.open-details {
  flex: none;
  gap: 4px;
  padding-inline: 4px;
  color: var(--blue);
}
@container (max-width: 600px) {
  .graph-head:has(.open-details) .compact-labels {
    display: flex;
  }
  .graph-head:has(.open-details) .labels {
    display: none;
  }
}
.counts {
  overflow: hidden;
  text-overflow: ellipsis;
}
.segments {
  padding: 2px;
}
.segments button {
  height: 25px;
  font-size: 12px;
  padding-inline: 10px;
}
.modes .on {
  color: var(--blue);
  font-weight: 600;
}
.compact-labels {
  display: none;
  flex: none;
}
.modes svg {
  width: 14px;
  height: 14px;
}
.legend {
  padding: 9px 16px;
  border-bottom: 1px solid var(--line);
  font-size: 11px;
  gap: 17px;
  background: var(--stripe);
  flex: none;
}
.legend span:not(.target) {
  flex: none;
}
.legend i {
  width: 21px;
  border-top: 2px solid var(--blue);
}
.legend .catalog-key i {
  border-color: var(--green);
  border-top-style: dashed;
}
.legend .target {
  display: block;
  margin-left: auto;
}
.legend.navigating {
  flex-wrap: wrap;
  row-gap: 3px;
  padding-block: 4px;
}
.navigating .target {
  flex: 1 1 0;
  margin: 0;
  min-width: 0;
}
.notes {
  padding: 5px 14px;
  background: color-mix(in srgb, var(--amber) 7%, var(--surface));
  font-size: 12px;
  line-height: 1.6;
  max-height: 21%;
  overflow: auto;
  flex: none;
}
.notes summary {
  cursor: pointer;
  list-style: none;
}
.notes summary span:first-of-type {
  flex: none;
}
.notes details[open] summary .name {
  display: none;
}
.notes details[open] summary svg:last-child {
  transform: rotate(180deg);
}
.notes svg {
  color: var(--amber);
  width: 14px;
}
.notes summary::-webkit-details-marker {
  display: none;
}
.messages {
  margin: 3px 0 3px 20px;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 9px;
  align-items: center;
  justify-content: center;
  color: var(--sub);
  overflow: auto;
  text-align: center;
  padding: 20px;
}
.empty strong {
  font-size: 15px;
  color: var(--fg);
}
.empty svg {
  width: 30px;
  height: 30px;
  stroke-width: 1.5;
}
.empty span {
  max-width: 440px;
  overflow-wrap: anywhere;
}
@container (max-width:515px) {
  .counts {
    display: none;
  }
}
@container (max-width:480px) {
  .modes svg {
    display: none;
  }
}
.object-mode {
  padding: 20px 14px;
  flex: 1;
  font-size: 13px;
  overflow: auto;
}
.object-mode svg {
  width: 16px;
  margin-right: 6px;
  vertical-align: middle;
  color: var(--blue);
}
.object-mode p {
  color: var(--sub);
  line-height: 1.65;
}
.definitions {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-left: 5px;
}
.definitions input {
  appearance: auto;
  accent-color: var(--blue);
  height: 14px;
  width: 14px;
  padding: 0;
  flex: none;
  margin: 0;
}
.legend {
  gap: 10px;
  padding-block: 4px;
}
.depth {
  width: 84px;
  appearance: auto;
}
.legend-control,
.depth {
  font-size: 11px;
  height: 24px;
  color: var(--sub);
  gap: 4px;
  padding: 0 5px;
}
.legend-control b {
  font-weight: 500;
}
.legend-control svg {
  width: 13px;
}
.legend-control[aria-pressed='true'] {
  color: var(--amber);
  background: color-mix(in srgb, var(--amber) 11%, transparent);
}
.cte-toggle {
  flex: none;
}
.cte-toggle[aria-expanded='false'] {
  color: var(--blue);
  background: var(--select);
}
@container (max-width:875px) {
  .enhanced .counts {
    display: none;
  }
}
@container (width < 480px) or (615px < width <= 875px) {
  .legend-control b {
    display: none;
  }
}
@container (max-width:680px) {
  .legend {
    gap: 4px;
    padding-inline: 6px;
  }
  .legend i {
    width: 11px;
  }
  .target {
    display: none !important;
  }
  .graph-head {
    gap: 4px;
  }
  .enhanced {
    padding-inline: 7px;
  }
  .enhanced .segments button {
    padding-inline: 4px;
  }
}
@container (max-width:515px) {
  .compact-labels {
    display: flex;
  }
  .labels {
    display: none;
  }
  .graph-head {
    padding-inline: 4px;
  }
  .graph-head .segments button {
    font-size: 11px;
    padding-inline: 3px;
  }
  .legend {
    font-size: 10px;
  }
  .depth {
    width: 65px;
  }
  .compact-labels select {
    width: 81px;
    padding-inline: 3px 15px;
    font-size: 11px;
  }
  .compact-labels svg {
    right: 2px;
  }
}
@container (max-width: 820px) {
  .navigating:has(.cte-toggle) :deep(.tools button span) {
    display: none;
  }
}
@container (max-width: 570px) {
  .navigating:has(.cte-toggle) .legend-control b {
    display: none;
  }
}
@container (max-width: 515px) {
  .navigating:has(.cte-toggle) {
    gap: 2px;
  }
  .navigating .cte-toggle svg {
    display: none;
  }
  .navigating:has(.cte-toggle) .icon {
    width: 22px;
  }
  .navigating:has(.cte-toggle) :deep(.tools button) {
    padding-inline: 3px;
  }
}
</style>
