<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronDown, ChevronUp, Columns3, KeyRound, CornerUpLeft } from '@lucide/vue'
import type { FieldRow } from '../lineage/fields'
import {
  objectName,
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
  related?: Set<FieldRow>
  enhanced: boolean
}>()
const emit = defineEmits<{ select: [id: string, column: string] }>()
const collapsed = ref(false)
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
  props.activeRow ? objectName(props.node) + '.' + props.activeRow.name : objectName(props.node),
)
watch(
  () => props.node,
  (node, old) => {
    catalog.value = !!node.metadata
    if (node.id !== old?.id) collapsed.value = false
  },
  { immediate: true },
)
watch(
  () => props.activeRow,
  async (row) => {
    if (!row) return
    catalog.value = !!props.node.metadata && (row.sqlIndex === undefined || (reads.value && !!row.column))
    collapsed.value = false
    await nextTick()
    const active = body.value?.querySelector('tr.highlight')
    if (active && body.value) {
      const bounds = body.value.getBoundingClientRect()
      const rect = active.getBoundingClientRect()
      const header = body.value.querySelector('thead')?.clientHeight ?? 0
      if (rect.top < bounds.top + header || rect.bottom > bounds.bottom)
        body.value.scrollTop += rect.top - bounds.top - Math.max(header, (bounds.height - rect.height) / 2)
    }
  },
)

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
  <section class="details" :class="{ collapsed }" aria-label="血缘详情">
    <div class="bar detail-head">
      <Columns3 class="sub" />
      <strong>{{ reads ? '字段详情' : '字段血缘' }}</strong>
      <span class="name object" :title="selectedName">{{ selectedName }}</span>
      <span class="grow" />
      <div v-if="node.metadata && !node.origin" class="segments">
        <button :aria-pressed="!catalog" :class="{ on: !catalog }" @click="catalog = false">
          SQL 静态
        </button>
        <button :aria-pressed="catalog" :class="{ on: catalog }" @click="catalog = true">
          数据库字段 · {{ columns.length }}
        </button>
      </div>
      <span v-else-if="node.origin || activeRow?.expanded === 'database'" class="green">数据库补充</span>
      <span v-else class="blue">SQL 静态</span>
      <button class="icon" :title="collapsed ? '展开详情' : '收起详情'" @click="collapsed = !collapsed">
        <ChevronUp v-if="collapsed" />
        <ChevronDown v-else />
      </button>
    </div>
    <div ref="body" class="body" :key="node.id" v-show="!collapsed">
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
            <tr v-for="col in columns" :key="col.name" :class="{ highlight: activeRow?.name === col.name }">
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
              <code>{{ field.name }}</code>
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
              <span v-for="name in field.unresolved" :key="name" class="amber">{{ name }} · 来源待定</span>
              <span v-if="!field.sources.length && !field.unresolved?.length" class="sub">—</span>
            </td>
            <td>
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
      <div v-else class="note sub">SQL 中没有可单独识别的字段。</div>
    </div>
  </section>
</template>
<style scoped>
.details {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--line);
  height: clamp(155px, 32%, 310px);
  min-width: 0;
  flex: none;
}
.details.collapsed {
  height: 39px;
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
</style>
