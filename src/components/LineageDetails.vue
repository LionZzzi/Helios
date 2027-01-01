<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  ListTree,
  Columns3,
  Table2,
  PanelRightClose,
  KeyRound,
  CornerUpLeft,
  Workflow,
  Pin,
  Minus,
  Plus,
  Scan,
  Maximize2,
} from '@lucide/vue'
import type { FieldGraph, FieldTrace, FieldRow } from '../lineage/fields'
import type { Target } from '../lineage/enrich'
import LineageImpact from './LineageImpact.vue'
import LineageEvidence from './LineageEvidence.vue'
import FieldFlow from './FieldFlow.vue'
import Fold from './Fold.vue'
import Modal from './Modal.vue'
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
  hiddenCtes: Set<string>
  activeRow?: FieldRow
  root?: FieldRow
  fields?: FieldGraph
  fieldData?: FieldGraph
  reorderRows: boolean
  trace?: FieldTrace
  related?: Set<FieldRow>
  enhanced: boolean
  databaseMode: boolean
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
  close: []
}>()
const closeButton = ref<HTMLButtonElement>()
defineExpose({ focus: () => closeButton.value?.focus() })
const flow = ref<InstanceType<typeof FieldFlow>>()
const expanded = ref(false)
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
      if (!relevant) return false
      const key = JSON.stringify([
        source.nodeId,
        source.index,
        condition.role,
        condition.range?.from,
        condition.range?.to,
      ])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }) ?? []
  )
})
const body = ref<HTMLElement>()
const observer = new ResizeObserver(scrollToField)
watch(body, (el) => {
  observer.disconnect()
  if (el) observer.observe(el)
})
onBeforeUnmount(() => observer.disconnect())
const catalog = ref(false)
const nodeMap = computed(() => new Map(props.nodes.map((node) => [node.id, node])))
const hiddenSteps = computed(() => {
  const hidden = props.hiddenCtes
  if (!hidden.size) return []
  const steps = new Map<string, FieldRow[]>()
  if (props.trace) {
    for (const row of props.trace.rows) {
      if (!hidden.has(row.nodeId)) continue
      if (!steps.has(row.nodeId)) steps.set(row.nodeId, [])
      steps.get(row.nodeId)!.push(row)
    }
  } else {
    // For an object, show the hidden steps up to the next visible objects.
    for (const direction of ['from', 'to'] as const) {
      const queue = new Set([props.node.id])
      for (const id of queue) {
        for (const edge of props.edges) {
          const next = direction === 'from' ? edge.to : edge.from
          if (edge[direction] !== id || !hidden.has(next)) continue
          queue.add(next)
          steps.set(next, [])
        }
      }
    }
  }
  return props.nodes
    .filter((node) => steps.has(node.id))
    .map((node) => {
      const rows = steps.get(node.id)!
      const indices = new Set(rows.map((r) => r.sqlIndex))
      const fields = rows.length ? node.fields.filter((_, i) => indices.has(i)) : node.fields
      const conditions = [...(node.conditions ?? []), ...fields.flatMap((f) => f.conditions ?? [])]
      return { node, fields, conditions, row: rows.length === 1 ? rows[0] : undefined }
    })
})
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
  (node) => {
    catalog.value = !!node.metadata && !node.fromView && !node.write
  },
  { immediate: true },
)
watch(
  () => props.activeRow,
  (row) => {
    if (!row) return
    catalog.value = !!props.node.metadata && (row.sqlIndex === undefined || (reads.value && !!row.column))
  },
)
watch([() => props.activeRow, () => props.node], () => {
  if (tab.value === 'impact') body.value?.scrollTo(0, 0)
})
function scrollToField() {
  if (!props.activeRow || !body.value) return
  const active = body.value.querySelector('tr.highlight')
  if (!active) return
  const bounds = body.value.getBoundingClientRect()
  const rect = active.getBoundingClientRect()
  const header = body.value.querySelector('thead')?.clientHeight ?? 0
  if (rect.top < bounds.top + header || rect.bottom > bounds.bottom)
    body.value.scrollTop += rect.top - bounds.top - Math.max(header, (bounds.height - rect.height) / 2)
}
watch([() => props.activeRow, () => props.related, showFlow, catalog, tab], scrollToField, {
  flush: 'post',
})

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
  const field = row?.resolvedSources
    ? { ...original, name: row.name, sources: row.resolvedSources }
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
  <aside class="details" aria-label="血缘详情">
    <div class="bar panel-head">
      <ListTree class="blue" />
      <strong>血缘详情</strong>
      <span class="grow" />
      <small v-if="databaseMode" class="green">数据库图谱</small>
      <small
        v-else-if="
          objectMode || node.origin || (tab === 'source' && catalog) || activeRow?.expanded === 'database'
        "
        class="green"
      >
        数据库补充
      </small>
      <small v-else class="blue">
        {{ node.kind === 'job' || node.kind === 'dataset' ? '运行事件' : 'SQL 静态' }}
      </small>
      <button ref="closeButton" class="icon" title="收起详情" @click="emit('close')">
        <PanelRightClose />
      </button>
    </div>
    <div class="detail-head">
      <div class="segments sections" role="group" aria-label="详情内容">
        <button :aria-pressed="tab === 'source'" :class="{ on: tab === 'source' }" @click="tab = 'source'">
          来源与计算
        </button>
        <button :aria-pressed="tab === 'impact'" :class="{ on: tab === 'impact' }" @click="tab = 'impact'">
          影响分析
        </button>
        <button :aria-pressed="tab === 'issues'" :class="{ on: tab === 'issues' }" @click="tab = 'issues'">
          诊断{{ reports.length ? ' · ' + reports.length : '' }}
        </button>
      </div>
      <div v-if="tab !== 'issues'" class="selection line">
        <Columns3 v-if="activeRow" class="sub" />
        <Table2 v-else class="sub" />
        <strong class="name grow" :title="[selectedName, formula].filter(Boolean).join('\n')">
          {{ selectedName }}
        </strong>
        <button
          v-if="activeRow && tab === 'source'"
          class="toggle"
          :aria-pressed="showFlow"
          aria-label="字段流向"
          :title="showFlow ? '隐藏字段流向' : '显示字段流向'"
          @click="flowPreference = !showFlow"
        >
          <Workflow />
          字段流向
        </button>
      </div>
    </div>
    <Fold v-if="activeRow && trace && fields" :open="showFlow">
      <Teleport to="body" :disabled="!expanded">
        <component
          :is="expanded ? Modal : 'div'"
          v-bind="expanded ? { title: '字段流向', width: 960 } : {}"
          class="flow-panel"
          @close="expanded = false"
        >
          <div class="flow-bar line">
            <strong v-if="expanded" class="name" :title="selectedName">{{ selectedName }}</strong>
            <code class="name grow" :title="formula">{{ formula }}</code>
            <button
              v-if="root && root !== activeRow"
              class="anchor"
              :aria-label="'返回追踪字段 ' + fields.label(root)"
              :title="'返回追踪字段 ' + fields.label(root)"
              @click="emit('inspect', root)"
            >
              <Pin />
              <span class="name">{{ fields.label(root) }}</span>
            </button>
            <div v-if="flow" class="flow-tools" role="group" aria-label="流向图缩放">
              <button class="icon" title="缩小流向图" @click="flow.zoom(flow.view.scale / 1.2)">
                <Minus />
              </button>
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
              <button v-if="!expanded" class="icon" title="展开流向图" @click="expanded = true">
                <Maximize2 />
              </button>
            </div>
          </div>
          <FieldFlow
            :reorder-rows
            ref="flow"
            :nodes
            :fields
            :trace
            :active="activeRow"
            :aria-description="root && '追踪 ' + fields.label(root)"
            @inspect="emit('inspect', $event)"
          />
        </component>
      </Teleport>
    </Fold>
    <div ref="body" class="body" :key="tab === 'source' ? node.id + tab : tab">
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
        <LineageEvidence v-if="fieldData" :nodes :edges :graph="fieldData" :reports :statements :scope />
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
        <div
          v-if="node.metadata && (!node.origin || node.fromView || (databaseMode && !reads))"
          class="segments data-source"
        >
          <button :aria-pressed="!catalog" :class="{ on: !catalog }" @click="catalog = false">
            {{
              node.fromView ? '视图定义' : databaseMode ? '写入来源' : objectMode ? '引用信息' : 'SQL 静态'
            }}
          </button>
          <button :aria-pressed="catalog" :class="{ on: catalog }" @click="catalog = true">
            数据库字段 · {{ columns.length }}
          </button>
        </div>
        <div v-if="activeRow" class="warnings">
          <span v-if="activeRow.issue || activeRow.pending" class="amber">
            {{ activeRow.issue || '来源待定' }} · 不计入已确认关系
          </span>
          <span v-if="activeRow.tableOnly || activeRow.incompleteDownstream" class="amber">
            部分视图仅有表依赖，字段映射未解析
          </span>
          <span v-if="activeRow.transformation === '行数统计'">
            统计当前查询处理后的行数，不依赖单个列值
          </span>
        </div>
        <div v-if="influences.length" class="conditions">
          <small>影响条件</small>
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
        <details v-if="hiddenSteps.length" open class="cte-steps" aria-label="隐藏的 CTE">
          <summary>隐藏的 CTE · {{ hiddenSteps.length }}</summary>
          <div v-for="step in hiddenSteps" :key="step.node.id" class="cte-step">
            <button
              class="source column-name"
              :aria-label="'定位 CTE ' + step.node.name"
              title="在图中展开并定位"
              @click="emit('pick', step.node.id, step.row)"
            >
              {{ step.node.name }}
              <CornerUpLeft />
            </button>
            <div v-for="(field, i) in step.fields" :key="i" class="cte-expression">
              <small v-if="field.transformation" class="badge">{{ field.transformation }}</small>
              <code>{{ field.name }} = {{ field.expression }}</code>
            </div>
            <div v-if="step.conditions.length" class="conditions">
              <button
                v-for="(condition, i) in step.conditions"
                :key="i"
                class="condition"
                @click="
                  condition.range
                    ? emit('locate', condition.range)
                    : emit('select', condition.nodeId, condition.column)
                "
              >
                {{ condition.role }} · {{ sourceLabel(condition) }}
              </button>
            </div>
          </div>
        </details>
        <div class="note" v-if="node.run">作业完成 · {{ node.run.time }} · 运行 ID {{ node.run.id }}</div>
        <div class="note" v-if="node.write">
          第 {{ node.statement }} 句 · {{ node.write }}
          <span v-if="node.write === 'INSERT'">追加写入，脚本开始前的数据来源未知</span>
          <span v-if="node.clearsRows">全量清空，旧值不再向后传递</span>
          <span v-else-if="node.write === 'DELETE'">删除会改变保留的行集</span>
          <span v-if="node.positional" class="amber">写入列顺序待核实</span>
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
                <th>字段名 / 数据类型</th>
                <th>字段备注</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="col in columns"
                :key="col.name"
                :class="{ highlight: activeRow?.name === col.name }"
              >
                <td>
                  <code class="column-name">{{ col.name }}</code>
                  <small class="attributes">
                    <code>{{ col.ty || '—' }}</code>
                    <span v-if="col.pk">
                      <KeyRound class="amber" />
                      主键
                    </span>
                    <span v-if="col.generated">自动生成</span>
                    <span v-if="col.nullable != null">{{ col.nullable ? '允许为空' : '非空' }}</span>
                  </small>
                </td>
                <td class="comment">{{ col.comment?.trim() || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <table v-else-if="displayFields.length" aria-label="SQL 静态字段">
          <thead>
            <tr>
              <th>
                <div class="line">
                  {{ reads ? '引用字段' : '输出字段' }} · {{ displayFields.length }}
                  <span class="grow" />
                  <span v-if="enhanced && !reads && !databaseMode" class="green">数据库补充 · 源字段</span>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="({ field, row, highlight }, i) in displayFields" :key="i" :class="{ highlight }">
              <td>
                <div class="field-title line">
                  <button v-if="row" class="source column-name" @click="emit('pick', node.id, row)">
                    {{ field.name }}
                  </button>
                  <code v-else class="column-name">{{ field.name }}</code>
                  <small v-if="reads">{{ field.name === '*' ? '全部字段（未展开）' : '显式引用' }}</small>
                  <small v-else-if="field.transformation" class="badge">{{ field.transformation }}</small>
                  <span class="grow" />
                  <button
                    v-if="field.ranges?.length"
                    class="line-link link"
                    title="定位到 SQL"
                    @click="emit('locate', field.ranges[0])"
                  >
                    第 {{ field.ranges[0].line }} 行
                  </button>
                </div>
                <code v-if="!reads && field.expression" class="expression">{{ field.expression }}</code>
                <div v-if="!reads" class="sources">
                  <small>直接来源</small>
                  <div>
                    <button
                      class="source"
                      v-for="(from, j) in field.sources"
                      :key="j"
                      @click="emit('select', from.nodeId, from.column)"
                    >
                      {{ sourceLabel(from) }}
                    </button>
                    <div
                      v-for="name in row?.resolvedSources ? [] : field.unresolved"
                      :key="name"
                      class="amber"
                    >
                      {{ name }} · 来源待定
                    </div>
                    <span v-if="!field.sources.length && !field.unresolved?.length" class="sub">
                      {{ field.transformation === '行数统计' ? '当前行集' : '—' }}
                    </span>
                  </div>
                </div>
                <div v-if="enhanced && row?.comment" class="source-note">
                  <small :title="row.comment.label">
                    {{ row.comment.column !== row.column ? '沿用源字段备注' : '字段备注' }}
                  </small>
                  <span class="comment">{{ row.comment.text }}</span>
                </div>
                <template v-if="enhanced && !reads">
                  <small class="metadata">{{ hints(field).join('，') }}</small>
                  <div
                    v-for="note in row?.sourceComments"
                    :key="note.label"
                    class="source-note"
                    :title="note.label"
                  >
                    <small>
                      来源备注{{
                        field.sources.length > 1 || row!.sourceComments!.length > 1
                          ? ' · ' + note.label
                          : ''
                      }}
                    </small>
                    <span class="comment">{{ note.text }}</span>
                  </div>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else class="note sub">没有可单独识别的字段。</div>
      </template>
    </div>
  </aside>
</template>
<style scoped>
.details,
.details button {
  font-size: 12px;
}
.panel-head {
  gap: 8px;
  height: 43px;
  padding-inline: 13px 8px;
}
.panel-head strong {
  font-size: 13px;
}
.detail-head {
  flex: none;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}
.segments {
  padding: 2px;
}
.segments .on {
  color: var(--blue);
  font-weight: 600;
}
.segments button {
  height: 25px;
  padding-inline: 5px;
}
.selection {
  min-height: 25px;
  margin-top: 9px;
}
.selection strong {
  font-family: var(--mono);
  user-select: text;
  -webkit-user-select: text;
}
.details svg:not(.panel-head svg) {
  width: 14px;
  height: 14px;
}
.toggle {
  gap: 4px;
  padding: 4px 6px;
  color: var(--sub);
  flex: none;
}
.toggle[aria-pressed='true'] {
  background: var(--select);
  color: var(--blue);
}
.flow-tools {
  display: flex;
  flex: none;
}
.anchor {
  color: var(--blue);
  min-width: 26px;
  max-width: 25%;
  gap: 4px;
  padding: 4px 6px;
}
.flow-tools .percent {
  width: 41px;
  font: 11px var(--mono);
}
.flow-panel {
  flex: none;
}
.flow-bar {
  padding: 4px 8px 4px 13px;
  border-bottom: 1px solid var(--line);
}
.flow-bar code {
  font-family: var(--mono);
  font-size: 11px;
}
.flow-bar strong {
  max-width: 36%;
}
.flow-canvas {
  height: clamp(120px, 23vh, 260px);
}
dialog .flow-canvas {
  height: 59vh;
}
.body {
  overflow: auto;
  min-height: 0;
  flex: 1;
  -webkit-user-select: text;
  user-select: text;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.note,
.warnings > span {
  display: block;
  padding: 9px 13px;
  border-bottom: 1px solid var(--line);
}
.note code,
.note span {
  display: block;
}
.note.statement {
  width: 100%;
  white-space: normal;
  color: var(--blue);
  text-align: left;
  border-radius: 0;
}
.data-source {
  margin: 9px 12px;
}
.conditions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  padding: 9px 13px;
  border-bottom: 1px solid var(--line);
}
.cte-steps {
  padding: 9px 13px;
  border-bottom: 1px solid var(--line);
}
.cte-steps summary {
  color: var(--sub);
  cursor: pointer;
  font-size: 11px;
}
.cte-step {
  margin-top: 8px;
  padding-left: 9px;
  border-left: 2px solid var(--select);
}
.cte-step svg {
  vertical-align: middle;
}
.cte-expression {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
}
.cte-expression code {
  font-family: var(--mono);
  white-space: pre-wrap;
}
.cte-expression small {
  flex: none;
}
.cte-step .conditions {
  margin-top: 5px;
  padding: 0;
  border: none;
}
.condition,
.badge {
  border-radius: 4px;
  padding: 2px 6px;
  background: var(--strip);
}
.details .condition {
  color: var(--amber);
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
  font-size: 11px;
  white-space: normal;
  text-align: left;
  max-width: 100%;
}
table {
  width: 100%;
  table-layout: fixed;
  border-spacing: 0;
}
th,
td {
  padding: 10px 13px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--line);
}
th {
  position: sticky;
  top: 0;
  background: var(--stripe);
  font-size: 11px;
  padding-block: 6px;
  color: var(--sub);
  font-weight: 500;
}
tr.highlight {
  background: var(--select);
  box-shadow: inset 3px 0 var(--blue);
}
.column-name {
  font: 600 12px var(--mono);
  overflow-wrap: anywhere;
}
.attributes,
.field-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
}
.attributes {
  margin-top: 4px;
}
.source {
  display: block;
  text-align: left;
  white-space: normal;
  font-family: var(--mono);
  padding: 1px 0;
  max-width: 100%;
  color: var(--blue);
}
.source:hover {
  text-decoration: underline;
}
.details .line-link {
  padding: 2px 4px;
  font-size: 11px;
}
.expression,
.comment {
  white-space: pre-wrap;
}
.expression {
  display: block;
  margin: 5px 0;
  font-family: var(--mono);
}
.sources {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
}
.source-note,
.metadata:not(:empty) {
  display: block;
  margin-top: 4px;
}
.source-note small {
  margin-right: 7px;
}
</style>
