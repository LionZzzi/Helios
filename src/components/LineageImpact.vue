<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, shallowRef } from 'vue'
import { Download, FolderSearch, Search } from '@lucide/vue'
import { impact, impactCsv, type ImpactRow } from '../lineage/impact'
import type { Direction, FieldGraph, FieldRow } from '../lineage/fields'
import { objectName, type DiagramNode, type DiagramEdge } from '../lineage/model'
import { message, saveText } from '../api'
import { notify, w } from '../work'
import { findReferences, type LocalQuery, type Reference } from '../lineage/references'
import type { Target } from '../lineage/enrich'
import Modal from './Modal.vue'
const props = defineProps<{
  node: DiagramNode
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  fields?: FieldGraph
  active?: FieldRow
  scope: string
  target?: Target
}>()
defineEmits<{ pick: [id: string, row?: FieldRow] }>()
const direction = ref<Direction>('down'),
  depth = ref(200),
  query = ref(''),
  type = ref(''),
  limit = ref(80)
const name = computed(() => (props.active ? props.fields!.label(props.active) : objectName(props.node)))
const files = ref<HTMLInputElement>()
const local = shallowRef<Reference[]>([])
const selectedQuery = shallowRef<Reference>()
const summary = ref('')
const checking = ref(false)
let controller: AbortController | undefined
function isLocal(row: ImpactRow): row is Reference {
  return 'sql' in row
}
function reset() {
  controller?.abort()
  local.value = []
  summary.value = ''
  selectedQuery.value = undefined
  checking.value = false
}
watch([() => props.active, () => props.node, () => props.target?.id, () => props.target?.db], reset)
onBeforeUnmount(reset)
async function scan(sources: LocalQuery[]) {
  const target = props.target
  if (!target) return
  reset()
  const task = new AbortController()
  controller = task
  checking.value = true
  type.value = ''
  direction.value = 'down'
  try {
    const result = await findReferences(
      sources,
      target.kind,
      props.node,
      props.active?.name,
      task.signal,
      target.db,
    )
    if (task.signal.aborted) return
    local.value = result.rows
    summary.value =
      '已检查 ' +
      result.checked +
      ' 份本地 SQL，命中 ' +
      result.rows.length +
      ' 份' +
      (result.partial ? '，部分解析 ' + result.partial + ' 份' : '') +
      (result.skipped ? '，跳过 ' + result.skipped + ' 份' : '')
  } catch (e) {
    if (!task.signal.aborted) summary.value = message(e)
  } finally {
    if (!task.signal.aborted) checking.value = false
  }
}
function checkWorkspace() {
  const target = props.target!
  const matches = (item: { id: string; db: string }) => item.id === target.id && item.db === target.db
  const queries: LocalQuery[] = [
    ...w.tabs.filter((t) => matches(t) && t.type === 'query').map((t) => ({ ...t, origin: '打开的查询' })),
    ...w.library.filter(matches).map((t) => ({ ...t, origin: 'SQL 库' })),
    ...w.history
      .filter((t) => matches(t) && !t.error)
      .map((t) => ({ ...t, origin: '执行历史 ' + (t.date ?? '') + ' ' + t.time })),
  ]
  scan(
    queries.map((q) => ({
      ...q,
      schema: target.kind === 'postgres' ? q.schema || 'public' : props.node.schema,
    })),
  )
}
async function checkFiles() {
  const list = Array.from(files.value?.files ?? [])
  if (!list.length) return
  files.value!.value = ''
  const node = props.node
  if (list.reduce((n, f) => n + f.size, 0) > 8000000) return notify('请分批选择文件，每次不超过 8 MB', true)
  try {
    const sources = await Promise.all(
      list.map(async (file) => ({
        title: file.name,
        sql: await file.text(),
        schema: node.schema,
        origin: '选定文件',
      })),
    )
    if (node === props.node) await scan(sources)
  } catch (e) {
    notify(message(e), true)
  }
}
const all = computed(() => [
  ...impact(
    props.nodes,
    props.edges,
    props.fields,
    props.node.id,
    props.active,
    direction.value,
    depth.value,
  ),
  ...(direction.value === 'down' ? local.value : []),
])
const filtered = computed(() =>
  all.value.filter(
    (r) =>
      (!type.value || r.type === type.value) &&
      [r.name, r.via, r.reason].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const levels = computed(() => {
  const groups = new Map<number, ImpactRow[]>()
  for (const row of filtered.value.slice(0, limit.value)) {
    if (!groups.has(row.depth)) groups.set(row.depth, [])
    groups.get(row.depth)!.push(row)
  }
  return groups
})
watch([direction, depth, query, type, () => props.active, () => props.node], () => (limit.value = 80))
watch([direction, depth, () => props.node], () => (type.value = ''))
async function download() {
  try {
    if (
      await saveText(
        'Helios-impact.csv',
        impactCsv(
          filtered.value,
          name.value,
          direction.value,
          props.scope + (local.value.length && direction.value === 'down' ? '与本地引用' : ''),
        ),
      )
    )
      notify('已导出影响清单')
  } catch (e) {
    notify(message(e), true)
  }
}
</script>
<template>
  <div class="impact-filters">
    <select v-model="direction" aria-label="影响方向">
      <option value="down">下游</option>
      <option value="up">上游</option>
    </select>
    <select v-model="depth" aria-label="影响层数">
      <option :value="1">直接关联</option>
      <option :value="2">两层内</option>
      <option :value="200">全部层级</option>
    </select>
    <select v-model="type" aria-label="影响对象类型">
      <option value="">全部类型</option>
      <option v-for="label in new Set(all.map((r) => r.type))" :key="label">{{ label }}</option>
    </select>
    <input type="search" v-model="query" placeholder="筛选名称、路径或条件" aria-label="筛选影响对象" />
    <button @click="download" :disabled="!filtered.length" title="导出筛选后的全部影响记录">
      <Download />
      导出 CSV
    </button>
    <template v-if="target && direction === 'down'">
      <button
        :disabled="checking"
        class="local"
        @click="checkWorkspace"
        title="检查当前连接、数据库下打开的查询、SQL 库及成功的执行历史"
      >
        <Search />
        查本地引用
      </button>
      <button
        :disabled="checking"
        @click="files?.click()"
        title="选择 SQL 文件，未限定表按当前对象的模式匹配"
      >
        <FolderSearch />
        查文件
      </button>
      <input hidden type="file" accept=".sql" multiple ref="files" @change="checkFiles" />
    </template>
  </div>
  <p>
    {{ scope }} · {{ filtered.length }} 项
    <span v-if="active">含间接影响，不计入未核实连线</span>
  </p>
  <p v-if="direction === 'down' && (checking || summary)">{{ checking ? '正在本地分析…' : summary }}</p>
  <Teleport v-if="selectedQuery" to="body">
    <Modal :title="selectedQuery.name" :width="640" @close="selectedQuery = undefined">
      <pre>{{ selectedQuery.sql }}</pre>
    </Modal>
  </Teleport>
  <table v-if="filtered.length" aria-label="影响清单">
    <tbody v-for="[level, rows] in levels" :key="level" :aria-label="'第 ' + level + ' 层'">
      <tr v-for="(r, i) in rows" :key="r.name + r.id">
        <td>
          <div v-if="!i" class="level">第 {{ level }} 层</div>
          <div class="result">
            <div class="line">
              <button v-if="isLocal(r)" @click="selectedQuery = r">{{ r.name }}</button>
              <button v-else @click="$emit('pick', r.id, r.field)">{{ r.name }}</button>
              <small>{{ r.type }}</small>
            </div>
            <small>{{ r.reason }} · {{ r.origin }}</small>
            <small v-if="r.depth > 1 || r.via !== name">经由 {{ r.via }}</small>
          </div>
        </td>
      </tr>
    </tbody>
  </table>
  <p v-else>当前范围没有匹配项。未采集的依赖无法排除。</p>
  <button v-if="limit < filtered.length" @click="limit += 80">显示更多</button>
</template>
<style scoped>
.impact-filters {
  display: grid;
  grid-template-columns: 0.8fr 1fr 1fr;
  gap: 7px 6px;
  padding: 12px 12px 2px;
}
.impact-filters :is(select, input, button) {
  height: 26px;
  min-width: 0;
  font-size: 12px;
  padding-inline: 6px;
}
select {
  appearance: auto;
  text-overflow: ellipsis;
}
input {
  grid-column: span 2;
}
button {
  padding-inline: 0;
  font-size: 12px;
  color: var(--blue);
  gap: 4px;
}
svg {
  width: 14px;
}
p {
  color: var(--sub);
  font-size: 11px;
  margin: 8px 13px;
}
p span {
  display: block;
}
table {
  table-layout: fixed;
  border-spacing: 0;
  width: 100%;
  font-size: 12px;
}
td {
  padding: 0;
  border-bottom: 1px solid var(--line);
}
.level {
  background: var(--stripe);
  color: var(--sub);
  font-size: 11px;
  padding: 5px 13px;
  border-bottom: 1px solid var(--line);
}
.result {
  padding: 8px 13px;
}
.result .line {
  justify-content: space-between;
  margin-bottom: 3px;
}
.line small {
  flex: none;
}
.result > small {
  display: block;
}
td button {
  padding: 1px 0;
  min-width: 0;
  font-family: var(--mono);
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
td button:hover {
  text-decoration: underline;
}
.impact-filters button {
  padding-inline: 2px;
}
.impact-filters .local {
  grid-column: span 2;
}
pre {
  white-space: pre-wrap;
  max-height: 55vh;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 10px 18px;
  user-select: text;
  -webkit-user-select: text;
}
input[hidden] {
  display: none;
}
</style>
