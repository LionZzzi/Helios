<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ChevronDown,
  ChevronUp,
  KeyRound,
  CornerUpLeft,
  Workflow,
  Pin,
  Minus,
  Plus,
  Scan,
} from '@lucide/vue'
import type { FieldGraph, FieldTrace, FieldRow } from '../lineage/fields'
import { resize } from '../work'
import type { Target } from '../lineage/enrich'
import LineageImpact from './LineageImpact.vue'
import FieldFlow from './FieldFlow.vue'
import {
  objectName,
  type StatementInfo,
  type SqlRange,
  type DiagramNode,
  type DiagramEdge,
  type FieldSource,
  type LineageField,
} from '../lineage/model'

const props = defineProps<{
  node: DiagramNode
  rows?: FieldRow[]
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  activeRow?: FieldRow
  root?: FieldRow
  fields?: FieldGraph
  trace?: FieldTrace
  related?: Set<FieldRow>
  enhanced: boolean
  scope: string
  reports: string[]
  statements?: StatementInfo[]
  objectMode: boolean
  target?: Target
}>()
const emit = defineEmits<{
  pick: [id: string, row?: FieldRow]
  locate: [range: SqlRange]
  select: [id: string, column: string]
  inspect: [row: FieldRow]
}>()
const collapsed = ref(false)
const panel = ref<HTMLElement>()
const flow = ref<InstanceType<typeof FieldFlow>>()
const tab = ref<'source' | 'impact' | 'issues'>(props.objectMode ? 'impact' : 'source')
const flowPreference = ref<boolean>()
const showFlow = computed(
  () =>
    tab.value === 'source' &&
    (flowPreference.value ??
      (!!props.trace &&
        !props.related &&
        props.trace.rows.size < 12 &&
        [...props.trace.rows].some((r) => (props.fields?.up.get(r)?.length ?? 0) > 1))),
)
const influences = computed(() => {
  const seen = new Set<string>()
  return (
    props.fields?.influences.filter(({ source, targets, condition }) => {
      const relevant = props.activeRow
        ? source === props.activeRow || targets.includes(props.activeRow)
        : targets.some((r) => r.nodeId === props.node.id)
      // A view predicate can affect every projected column. Keep distinct SQL jump locations.
      if (!relevant || condition.range) return relevant
      const key = JSON.stringify([source.nodeId, source.index, condition.role])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }) ?? []
  )
})
function openTab(section: typeof tab.value) {
  tab.value = section
  collapsed.value = false
}
function toggleFlow() {
  flowPreference.value = !showFlow.value
  collapsed.value = false
}
const height = ref<number>()
const actual = ref(0)
const maximum = ref(0)
const minimum = 155
const observer = new ResizeObserver(() => {
  const el = panel.value!
  actual.value = el.offsetHeight
  maximum.value = Math.max(minimum, el.parentElement!.clientHeight - 134)
  scrollToField()
})
onMounted(() => {
  observer.observe(panel.value!)
  observer.observe(panel.value!.parentElement!)
})
onBeforeUnmount(() => observer.disconnect())
function setHeight(value: number) {
  height.value = Math.min(maximum.value, Math.max(minimum, value))
}
function drag(e: PointerEvent) {
  if (e.button || !e.isPrimary) return
  const start = actual.value
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  resize(e, (_, dy) => setHeight(start - dy))
}
const body = ref<HTMLElement>()
const catalog = ref(false)
const nodeMap = computed(() => new Map(props.nodes.map((node) => [node.id, node])))
const parents = computed(() =>
  props.edges
    .filter((edge) => edge.to === props.node.id && !edge.origin)
    .map((edge) => nodeMap.value.get(edge.from)!),
)
const physical = computed(() => ['table', 'view'].includes(props.node.kind))
const reads = computed(
  () => physical.value && !parents.value.length && !props.node.fields.some((field) => field.sources.length),
)
const selectedName = computed(() =>
  props.activeRow && props.fields ? props.fields.label(props.activeRow) : objectName(props.node),
)
const formula = computed(() => {
  const row = props.activeRow
  if (!row || !props.fields) return ''
  return (
    [
      row.issue || (row.pending && '来源待定'),
      (row.tableOnly || row.incompleteDownstream) && '仅表级，字段映射未解析',
      row.transformation,
      row.name === '*' && '通配符未展开',
      props.fields.expression(row),
    ]
      .filter(Boolean)
      .join(' · ') || '源字段'
  )
})
watch(
  () => props.node,
  (node, old) => {
    if (props.objectMode && !old) tab.value = 'impact'
    catalog.value = !!node.metadata && !node.fromView && !node.write
    if (node.id !== old?.id) collapsed.value = false
  },
  { immediate: true },
)
watch(
  () => props.activeRow,
  (row) => {
    if (!row) return
    catalog.value = !!props.node.metadata && (row.sqlIndex === undefined || (reads.value && !!row.column))
    collapsed.value = false
  },
)
function scrollToField() {
  if (collapsed.value || !props.activeRow || !body.value) return
  const active = body.value.querySelector('tr.highlight')
  if (!active) return
  const bounds = body.value.getBoundingClientRect()
  const rect = active.getBoundingClientRect()
  const header = body.value.querySelector('thead')?.clientHeight ?? 0
  if (rect.top < bounds.top + header || rect.bottom > bounds.bottom)
    body.value.scrollTop += rect.top - bounds.top - Math.max(header, (bounds.height - rect.height) / 2)
}
watch([() => props.activeRow, () => props.related, showFlow, catalog], scrollToField, { flush: 'post' })

const relatedRows = computed(
  () =>
    props.related &&
    [...props.related].filter((row) => row.nodeId === props.node.id).sort((a, b) => a.index - b.index),
)
const columns = computed(() => {
  const all = props.node.metadata?.columns ?? []
  if (!relatedRows.value) return all
  const names = new Set(relatedRows.value.map((row) => row.name))
  return all.filter((column) => names.has(column.name))
})
function sqlRow(index: number, row?: FieldRow) {
  const original = props.node.fields[index]
  const field = row?.expanded
    ? { ...original, name: row.name, sources: [{ nodeId: original.sources[0].nodeId, column: row.name }] }
    : original
  return { field, row, highlight: !!row && row === props.activeRow }
}
const displayFields = computed(() => {
  const rows = relatedRows.value ?? (props.enhanced && !reads.value ? props.rows : undefined)
  if (rows) return rows.flatMap((row) => (row.sqlIndex === undefined ? [] : [sqlRow(row.sqlIndex, row)]))
  const byIndex = new Map(props.rows?.filter((row) => !row.expanded).map((row) => [row.sqlIndex, row]))
  return props.node.fields.map((_, i) =>
    sqlRow(i, props.activeRow?.sqlIndex === i ? props.activeRow : byIndex.get(i)),
  )
})
function sourceLabel(source: FieldSource) {
  return objectName(nodeMap.value.get(source.nodeId)!) + '.' + source.column
}
function hints(field: LineageField) {
  const info: string[] = []
  const visited = new Set<FieldSource>()
  function collect(source: FieldSource) {
    if (visited.has(source)) return
    visited.add(source)
    const node = nodeMap.value.get(source.nodeId)
    if (!node) return
    if (node.kind === 'cte' || node.kind === 'subquery') {
      const fields =
        source.column === '*' ? node.fields : node.fields.filter((f) => f.name === source.column)
      if (source.column === '*' || fields.length === 1) {
        for (const nested of fields) nested.sources.forEach(collect)
      }
      return
    }
    if (!node.metadata) return
    const col = node.metadata.columns.find((c) => c.name === source.column)
    if (source.column === '*') {
      info.push(objectName(node) + ' · ' + node.metadata.columns.map((c) => c.name).join('、'))
    } else info.push(sourceLabel(source) + ' · ' + (col ? col.ty : '未匹配'))
  }
  field.sources.forEach(collect)
  for (const name of field.unresolved ?? []) {
    if (parents.value.length && parents.value.every((n) => n.metadata)) {
      const matching = parents.value.filter((n) => n.metadata!.columns.some((c) => c.name === name))
      if (matching.length === 1) info.push('仅匹配 ' + objectName(matching[0]) + '.' + name)
      else info.push(matching.length ? '多个对象含此字段' : '未匹配')
    }
  }
  return [...new Set(info)]
}
</script>

<template>
  <section
    ref="panel"
    id="lineage-details"
    class="details"
    :class="{ collapsed, tracing: activeRow && showFlow }"
    aria-label="血缘详情"
    :style="{ height: !collapsed && height ? height + 'px' : undefined }"
  >
    <div
      v-if="!collapsed"
      class="handle y"
      role="separator"
      tabindex="0"
      aria-label="上下分区高度"
      aria-orientation="horizontal"
      aria-controls="lineage-details"
      :aria-valuemin="minimum"
      :aria-valuemax="maximum"
      :aria-valuenow="actual"
      title="拖动调整高度，双击恢复"
      @pointerdown="drag"
      @dblclick="height = undefined"
      @keydown.up.prevent="setHeight(actual + 16)"
      @keydown.down.prevent="setHeight(actual - 16)"
      @keydown.home.prevent="height = undefined"
    />
    <div class="bar detail-head">
      <div class="segments sections" role="group" aria-label="详情内容">
        <button
          :aria-pressed="tab === 'source'"
          :class="{ on: tab === 'source' }"
          @click="openTab('source')"
        >
          来源与计算
        </button>
        <button
          :aria-pressed="tab === 'impact'"
          :class="{ on: tab === 'impact' }"
          @click="openTab('impact')"
        >
          影响分析
        </button>
        <button
          :aria-pressed="tab === 'issues'"
          :class="{ on: tab === 'issues' }"
          @click="openTab('issues')"
        >
          诊断{{ reports.length ? ' · ' + reports.length : '' }}
        </button>
      </div>
      <button
        v-if="activeRow && tab === 'source'"
        class="toggle"
        :aria-pressed="showFlow"
        aria-label="字段流向"
        :title="showFlow ? '隐藏字段流向' : '显示字段流向'"
        @click="toggleFlow"
      >
        <Workflow />
        字段流向
      </button>

      <span class="name object" :title="[selectedName, formula].filter(Boolean).join('\n')">
        {{ selectedName }}
        <template v-if="formula">· {{ formula }}</template>
      </span>
      <span class="grow" />
      <button
        v-if="flow && root && root !== activeRow && fields && !collapsed"
        class="anchor"
        :aria-label="'返回追踪字段 ' + fields.label(root)"
        :title="'返回追踪字段 ' + fields.label(root)"
        @click="emit('inspect', root)"
      >
        <Pin />
        <span class="name">{{ fields.label(root) }}</span>
      </button>
      <div v-if="flow && !collapsed" class="flow-tools" role="group" aria-label="流向图缩放">
        <button class="icon" title="缩小流向图" @click="flow.zoom(flow.view.scale / 1.2)"><Minus /></button>
        <button class="percent" title="流向图实际大小" @click="flow.zoom(1)">
          {{ Math.round(flow.view.scale * 100) }}%
        </button>
        <button
          class="icon"
          title="放大流向图"
          :disabled="flow.view.scale >= 2.5"
          @click="flow.zoom(flow.view.scale * 1.2)"
        >
          <Plus />
        </button>
        <button class="icon" title="适应流向图" @click="flow.fit()"><Scan /></button>
      </div>
      <div v-if="tab === 'source' && node.metadata && (!node.origin || node.fromView)" class="segments">
        <button :aria-pressed="!catalog" :class="{ on: !catalog }" @click="catalog = false">
          {{ node.fromView ? '视图定义' : objectMode ? '引用信息' : 'SQL 静态' }}
        </button>
        <button :aria-pressed="catalog" :class="{ on: catalog }" @click="catalog = true">
          数据库字段 · {{ columns.length }}
        </button>
      </div>
      <span
        v-else-if="objectMode || node.origin || activeRow?.expanded === 'database'"
        class="green source-key"
      >
        数据库补充
      </span>
      <span v-else class="blue source-key">
        {{ node.kind === 'job' || node.kind === 'dataset' ? '运行事件' : 'SQL 静态' }}
      </span>
      <button class="icon" :title="collapsed ? '展开详情' : '收起详情'" @click="collapsed = !collapsed">
        <ChevronUp v-if="collapsed" />
        <ChevronDown v-else />
      </button>
    </div>
    <FieldFlow
      v-if="activeRow && trace && fields && showFlow"
      v-show="!collapsed"
      ref="flow"
      :nodes
      :fields
      :trace
      :active="activeRow"
      :aria-description="root && '追踪 ' + fields.label(root)"
      @inspect="emit('inspect', $event)"
    />
    <div ref="body" class="body" :key="node.id + tab" v-show="!collapsed">
      <LineageImpact
        v-if="tab === 'impact'"
        :node
        :nodes
        :edges
        :fields
        :scope
        :active="activeRow"
        :target
        @pick="(id, row) => emit('pick', id, row)"
      />
      <template v-else-if="tab === 'issues'">
        <div class="note">
          {{ scope }} · {{ reports.length ? '请核对以下提示' : '未发现解析提示，未检查范围外的依赖' }}
        </div>
        <div v-for="text of reports" :key="text" class="note amber">{{ text }}</div>
        <button
          v-for="s in statements"
          :key="s.index"
          class="note statement"
          @click="emit('locate', { line: s.line, from: -1, to: -1 })"
        >
          第 {{ s.index }} 句 · {{ s.operation }} · 第 {{ s.line }} 行 · {{ s.issue ?? '已解析' }}
        </button>
      </template>
      <template v-else>
        <div class="explanation" v-if="activeRow && !showFlow">
          <strong>{{ selectedName }}</strong>
          <span class="badge">{{ activeRow.transformation || '源字段' }}</span>
          <button
            v-if="activeRow.ranges?.length"
            class="source"
            @click="emit('locate', activeRow.ranges[0])"
          >
            第 {{ activeRow.ranges[0].line }} 行
          </button>
          <span v-if="activeRow.issue || activeRow.pending" class="amber">
            {{ activeRow.issue || '来源待定' }} · 不计入已确认关系
          </span>
          <span v-if="activeRow.tableOnly || activeRow.incompleteDownstream" class="amber">
            部分视图仅有表依赖，字段映射未解析
          </span>
          <span v-if="activeRow.transformation === '行数统计'">
            统计当前查询处理后的行数，不依赖单个列值
          </span>
          <span v-if="node.fromView" class="green">视图定义</span>
        </div>
        <div v-if="!showFlow && influences.length" class="explanation">
          <span class="sub">影响条件</span>
          <button
            class="condition"
            v-for="({ condition, source }, index) of influences"
            :key="index"
            @click="condition.range ? emit('locate', condition.range) : emit('pick', source.nodeId, source)"
          >
            {{ condition.role }} · {{ fields!.label(source)
            }}{{ condition.range ? ' · 第 ' + condition.range.line + ' 行' : '' }}
          </button>
        </div>
        <div class="note" v-if="node.run">作业完成 · {{ node.run.time }} · 运行 ID {{ node.run.id }}</div>
        <div class="note" v-if="node.write">
          第 {{ node.statement }} 句 · {{ node.write }}
          <span v-if="node.write === 'INSERT'">追加写入，脚本开始前的数据来源未知</span>
          <span v-if="node.write === 'DELETE'">删除会改变保留的行集</span>
        </div>
        <div v-if="node.issue" class="note amber">数据库未匹配 · {{ node.issue }}</div>
        <template v-if="catalog && node.metadata">
          <div class="note object-note" v-if="node.metadata.comment?.trim()">
            <span class="sub">{{ node.metadata.kind === 'view' ? '视图备注' : '表备注' }}</span>
            <span class="comment">{{ node.metadata.comment.trim() }}</span>
          </div>
          <div class="note" v-if="node.metadata.kind === 'view'">
            <CornerUpLeft class="green" />
            视图上游
            <span v-if="!node.metadata.dependencies.length">未返回可见的上游对象</span>
            <code v-for="d in node.metadata.dependencies" :key="JSON.stringify(d)">
              {{ d.schema }}.{{ d.name }}
            </code>
          </div>
          <table aria-label="数据库字段">
            <thead>
              <tr>
                <th>字段名</th>
                <th>字段备注</th>
                <th>数据类型</th>
                <th>约束</th>
                <th>允许为空</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="col in columns"
                :key="col.name"
                :class="{ highlight: activeRow?.name === col.name }"
              >
                <td>
                  <code>{{ col.name }}</code>
                </td>
                <td class="comment">{{ col.comment?.trim() || '—' }}</td>
                <td>
                  <code>{{ col.ty || '—' }}</code>
                </td>
                <td>
                  <span v-if="col.pk">
                    <KeyRound class="amber" />
                    主键
                  </span>
                  <span v-else>{{ col.generated ? '自动生成' : '—' }}</span>
                </td>
                <td>{{ col.nullable == null ? '—' : col.nullable ? '是' : '否' }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <table v-else-if="displayFields.length" aria-label="SQL 静态字段">
          <thead>
            <tr>
              <th>{{ reads ? '引用字段' : '输出字段' }}</th>
              <th v-if="enhanced">字段备注</th>
              <th v-if="!reads">直接来源</th>
              <th>{{ reads ? 'SQL 引用' : '转换表达式' }}</th>
              <th v-if="enhanced && !reads" class="green">数据库补充 · 源字段</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="({ field, row, highlight }, i) in displayFields" :key="i" :class="{ highlight }">
              <td>
                <button v-if="row" class="source" @click="emit('pick', node.id, row)">
                  {{ field.name }}
                </button>
                <code v-else>{{ field.name }}</code>
              </td>
              <td v-if="enhanced">
                <span class="comment">{{ row?.comment?.text || '—' }}</span>
                <small
                  v-if="row?.comment && row.comment.column !== row.column"
                  class="origin"
                  :title="row.comment.label"
                >
                  沿用源字段备注
                </small>
              </td>
              <td v-if="!reads">
                <button
                  class="source"
                  v-for="(from, j) in field.sources"
                  :key="j"
                  @click="emit('select', from.nodeId, from.column)"
                >
                  {{ sourceLabel(from) }}
                </button>
                <span v-for="name in field.unresolved" :key="name" class="amber">
                  {{ name }} · 来源待定
                </span>
                <span v-if="!field.sources.length && !field.unresolved?.length" class="sub">
                  {{ field.transformation === '行数统计' ? '当前行集' : '—' }}
                </span>
              </td>
              <td>
                <small v-if="field.transformation" class="badge">{{ field.transformation }}</small>
                <code>
                  {{ reads ? (field.name === '*' ? '全部字段（未展开）' : '显式引用') : field.expression }}
                </code>
              </td>
              <td v-if="enhanced && !reads">
                {{ hints(field).join('，') || '—' }}
                <div
                  v-for="note in row?.sourceComments"
                  :key="note.label"
                  class="source-note"
                  :title="note.label"
                >
                  <small class="sub">
                    来源备注{{
                      field.sources.length > 1 || row!.sourceComments!.length > 1 ? ' · ' + note.label : ''
                    }}
                  </small>
                  <span class="comment">{{ note.text }}</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="note sub">没有可单独识别的字段。</div>
      </template>
    </div>
  </section>
</template>
<style scoped>
.details {
  position: relative;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
  height: clamp(178px, 37.5%, 310px);
  max-height: max(155px, 100% - 134px);
  min-width: 0;
  flex: none;
}
.details.collapsed {
  height: 39px;
}
.handle.y {
  touch-action: none;
  height: 7px;
  top: -4px;
  display: grid;
  place-items: center;
}
.handle.y::after {
  content: '';
  width: 38px;
  height: 3px;
  border-radius: 3px;
  background: var(--strong);
}
.handle.y:is(:hover, :focus-visible)::after {
  background: var(--blue);
}
.tracing .body {
  flex: 0 0 clamp(66px, 36%, 115px);
}
.tracing th,
.tracing td {
  padding-block: 4px;
}
.toggle {
  flex: none;
  font-size: 12px;
  height: 25px;
  font-weight: 600;
  padding-inline: 6px;
  gap: 4px;
}
.toggle[aria-pressed='true'] {
  color: var(--blue);
  background: var(--select);
}
.flow-tools {
  display: flex;
  align-items: center;
  flex: none;
}
.anchor {
  color: var(--blue);
  min-width: 26px;
  max-width: 25%;
  gap: 4px;
  padding: 4px 6px;
  font: 11px var(--mono);
}
.anchor svg {
  width: 13px;
  height: 13px;
}
.flow-tools svg,
.toggle svg {
  width: 14px;
  height: 14px;
}
.flow-tools .percent {
  width: 41px;
  font: 11px var(--mono);
}
.detail-head .segments {
  flex: none;
}
.tracing .object {
  color: var(--fg);
  user-select: text;
  -webkit-user-select: text;
}
@container (max-width:600px) {
  .anchor span {
    display: none;
  }
  .tracing .source-key,
  .toggle svg {
    display: none;
  }
  .tracing .detail-head {
    padding-inline: 5px;
    gap: 3px;
  }
  .tracing .detail-head .segments button {
    padding-inline: 4px;
  }
  .flow-tools .percent {
    display: none;
  }
}
.detail-head {
  height: 38px;
  gap: 8px;
  padding-inline: 14px 8px;
}
.detail-head strong {
  font-size: 13px;
}
.object {
  font: 12px var(--mono);
  color: var(--sub);
}
.body {
  overflow: auto;
  min-height: 0;
  flex: 1;
  -webkit-user-select: text;
  user-select: text;
}
.segments {
  padding: 2px;
}
.segments button {
  height: 22px;
  font-size: 11px;
}
.note {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
  padding: 8px 14px;
  font-size: 12px;
}
.object-note {
  align-items: baseline;
  flex-wrap: nowrap;
}
.object-note .sub {
  flex: none;
}
.comment {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.origin {
  display: block;
  color: var(--sub);
}
.source-note {
  margin-top: 3px;
}
.source-note small {
  margin-right: 5px;
}
table {
  width: 100%;
  font-size: 12px;
  line-height: 1.5;
  table-layout: fixed;
}
th,
td {
  padding: 7px 14px;
  vertical-align: top;
  text-align: left;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--stripe);
  font-weight: 500;
  font-size: 11px;
  color: var(--sub);
}
th:first-child {
  width: 21%;
}
th.green {
  color: var(--green);
}
tr.highlight {
  background: var(--select);
}
td svg {
  height: 13px;
  width: 13px;
}
.source {
  display: block;
  color: var(--blue);
  font-family: var(--mono);
  font-size: 12px;
  padding: 1px 0;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
  max-width: 100%;
}
.source:hover {
  text-decoration: underline;
}
@media (max-width: 1050px) {
  th,
  td {
    padding-inline: 8px;
  }
  .detail-head {
    gap: 5px;
  }
  th:first-child {
    width: 27%;
  }
}
@media (max-height: 650px) {
  .tracing .detail-head {
    height: 31px;
  }
  .tracing .body {
    flex-basis: clamp(57px, 32%, 100px);
  }
  .tracing th,
  .tracing td {
    padding-block: 2px;
  }
}

.explanation {
  padding: 6px 13px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  border-bottom: 1px solid var(--line);
}
.condition,
.badge {
  border-radius: 4px;
  background: var(--stripe);
  padding: 3px 6px;
  font-size: 11px;
  color: var(--sub);
}
.condition {
  color: var(--amber);
  white-space: normal;
}
.badge {
  display: inline-block;
  margin-right: 4px;
}
.statement {
  color: var(--blue);
}
.sections button {
  padding-inline: 8px;
}
.sections .on {
  color: var(--blue);
}
@container (max-width:780px) {
  .source-key {
    display: none;
  }
  .sections button {
    padding-inline: 5px;
  }
  .detail-head {
    gap: 4px;
    padding-inline: 6px;
  }
  .object {
    min-width: 0;
  }
  .tracing .sections {
    display: none;
  }
}
@container (max-width:550px) {
  .detail-head .segments:not(.sections) {
    max-width: 37%;
    overflow: auto;
  }
  .detail-head {
    overflow: auto;
  }
  .toggle {
    padding-inline: 4px;
  }
  .sections button {
    padding-inline: 4px;
  }
  .object {
    display: none;
  }
}
@container (max-width:560px) {
  .body table {
    min-width: 520px;
  }
  .body table:has(th.green) {
    min-width: 635px;
  }
}
</style>
