<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeftRight,
  Braces,
  CodeXml,
  Eye,
  FileOutput,
  KeyRound,
  ListCollapse,
  Map as MapIcon,
  Minus,
  Pause,
  Play,
  Plus,
  Scan,
  Table2,
} from '@lucide/vue'
import { objectName, type DiagramNode, type DiagramEdge, type LabelMode } from '../lineage/model'
import type { Direction, FieldGraph, FieldRow, FieldTrace } from '../lineage/fields'
import { collapseCtes, objectPathKey } from '../lineage/cte'
import { evidenceFor } from '../lineage/evidence'
import {
  neighborhood,
  layoutGraph,
  nodeHeight,
  nodeWidth,
  fieldHeader,
  fieldHeight,
} from '../lineage/layout'
import { w } from '../work'
import { useViewport } from '../lineage/viewport'
import { moveCards } from '../lineage/motion'
import LineageMap from './LineageMap.vue'

const props = defineProps<{
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  currentDatabase?: string
  hiddenCtes: Set<string>
  selected: string
  fieldData?: FieldGraph
  fieldMode: boolean
  reorderRows: boolean
  labelMode: LabelMode
  activeRow?: FieldRow
  trace?: FieldTrace
  path: FieldRow[]
  isolated: boolean
  vertical: boolean
  preview?: FieldRow
  depth: number
}>()
const emit = defineEmits<{
  select: [id: string, row?: FieldRow]
  browse: [id: string]
  preview: [row?: FieldRow]
  edge: [id: string, row: FieldRow | undefined, from: string, source?: FieldRow]
  depth: [value: number]
  jump: [row: FieldRow, direction: Direction]
  revealCtes: [ids: string[]]
}>()
const evidenceIndex = computed(() => new Map(props.nodes.map((n) => [n.id, n])))
const kinds = {
  source: { icon: Table2, label: '数据源' },
  table: { icon: Table2, label: '表' },
  view: { icon: Eye, label: '视图' },
  procedure: { icon: CodeXml, label: '存储过程' },
  cte: { icon: Braces, label: 'CTE' },
  subquery: { icon: CodeXml, label: '子查询' },
  result: { icon: FileOutput, label: '结果集' },
  dataset: { icon: Table2, label: '数据集' },
  job: { icon: CodeXml, label: '作业' },
}
const marker = useId()
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(motionPreference.matches)
const flowing = computed(() => w.lineageFlow ?? !reducedMotion.value)
const flowAction = computed(() => (flowing.value ? '关闭连线动画' : '开启连线动画'))
const fields = computed(() => (props.fieldMode ? props.fieldData : undefined))
const perLayer = ref(4)
// Keep both endpoints when inserting intermediate steps into a limited view.
const expandedPath = ref(new Set<string>())
function revealPath(edge: DiagramEdge) {
  if (!edge.via) return
  for (const id of [edge.from, ...edge.via, edge.to]) expandedPath.value.add(id)
  emit('revealCtes', edge.via)
}
watch([() => props.selected, () => props.nodes, () => props.depth], () => expandedPath.value.clear())
const objectEdges = computed(() => collapseCtes(props.edges, props.hiddenCtes))
const drawnFields = computed(() => {
  if (!fields.value) return
  return { rows: fields.value.rows, links: collapseCtes(fields.value.links, props.hiddenCtes) }
})
const drawnTrace = computed(() => {
  const trace = props.trace
  if (!trace || !drawnFields.value || !props.hiddenCtes.size) return trace
  return { ...trace, links: new Set<DiagramEdge>(drawnFields.value.links.filter(trace.includes)) }
})
const display = computed(() => {
  const selection =
    props.isolated && props.trace ? new Set([...props.trace.rows].map((r) => r.nodeId)) : undefined
  const nodes = props.nodes.filter(
    (n) => !props.hiddenCtes.has(n.id) && (!selection || selection.has(n.id)),
  )
  const edges = selection
    ? objectEdges.value.filter((e) => selection.has(e.from) && selection.has(e.to))
    : objectEdges.value
  const depth = props.depth < 0 ? (nodes.length > 12 ? 1 : 0) : props.depth
  const section = depth
    ? neighborhood(nodes, edges, props.selected, depth, perLayer.value, expandedPath.value)
    : { nodes, edges }
  const moreBranches =
    depth &&
    section.nodes.length < nodes.length &&
    neighborhood(nodes, edges, props.selected, depth, nodes.length, expandedPath.value).nodes.length >
      section.nodes.length
  return { ...section, depth, moreBranches, hidden: nodes.length - section.nodes.length }
})
const detailed = computed(() =>
  layoutGraph(
    display.value.nodes,
    display.value.edges,
    drawnFields.value,
    props.isolated ? drawnTrace.value : undefined,
    undefined,
    props.vertical,
    props.reorderRows,
  ),
)
const collapseMode = ref<'auto' | 'manual'>()
const compact = computed(() => !!collapseMode.value)
const graph = computed(() =>
  compact.value
    ? layoutGraph(display.value.nodes, display.value.edges, undefined, undefined, undefined, props.vertical)
    : detailed.value,
)
const badges = computed(() => {
  if (!props.hiddenCtes.size) return []
  const names = new Map(props.nodes.map((n) => [n.id, objectName(n)]))
  return graph.value.badges.flatMap(({ edge, x, y }) => {
    if (!edge.via) return []
    const route = names.get(edge.from) + ' → ' + names.get(edge.to)
    const steps = edge.via.map((id) => names.get(id)).join('、')
    const label = '经 ' + edge.via.length + ' 个 CTE'
    const title = route + ' · ' + label + '，展开 ' + steps
    return [{ edge, key: objectPathKey(edge), label, x, y, title }]
  })
})
const tracedObjects = computed(() => new Set(Array.from(props.trace?.rows ?? [], (row) => row.nodeId)))
const tracedEdges = computed(() => new Set(Array.from(drawnTrace.value?.links ?? [], objectPathKey)))
function related(edge: DiagramEdge) {
  if (!props.trace) return props.selected === edge.from || props.selected === edge.to
  return compact.value ? tracedEdges.value.has(objectPathKey(edge)) : drawnTrace.value?.links.has(edge)
}
const nextOnPath = computed(() => {
  const next = new Map<FieldRow, FieldRow>()
  const path = props.path.filter((row) => !props.hiddenCtes.has(row.nodeId))
  path.slice(1).forEach((row, i) => next.set(path[i], row))
  return next
})
// Paint a selected route last, above crossings. Keep the original index
// as the Vue key so selecting a branch never restarts every animation.
const paintedPaths = computed(() =>
  graph.value.paths
    .map(({ edge, d }, i) => {
      const adjacent = related(edge)
      const route = !!edge.source && nextOnPath.value.get(edge.source) === edge.target
      const order = (route ? 6 : adjacent ? 3 : 0) + (edge.role ? 0 : edge.unverified ? 1 : 2)
      return { edge, d, i, order, adjacent, route }
    })
    .sort((a, b) => a.order - b.order),
)
const dense = computed(() => props.vertical || graph.value.paths.length > 16)
const inspecting = computed(() => !!props.preview && !props.trace && !compact.value && !!fields.value)
const directions = {
  up: { label: '上游', icon: ChevronLeft },
  down: { label: '下游', icon: ChevronRight },
}
const counts = computed(() => {
  const row = props.activeRow
  return {
    up: (row && fields.value?.up.get(row)?.length) ?? 0,
    down: (row && fields.value?.down.get(row)?.length) ?? 0,
  }
})
function jumpTitle(row: FieldRow, direction: Direction) {
  const targets = fields.value![direction].get(row)
  const { label } = directions[direction]
  if (!targets)
    return unknown(row, direction)
      ? '存在条件影响或未核实关系，查看来源与计算'
      : '当前范围没有已确认的直接' + label
  const info = targets.length === 1 ? ' · ' + fields.value!.label(targets[0]) : '，点击选择'
  return label + ' ' + targets.length + ' 个字段' + info
}
function fieldTitle(row: FieldRow) {
  const note = row.comment
  const inherited = note && note.column !== row.column
  const column = row.column ?? note?.column
  return [
    fields.value!.label(row),
    column &&
      [row.column ? '类型' : '源字段类型', column.ty, column.pk && '主键'].filter(Boolean).join(' · '),
    note && (inherited ? '沿用 ' + note.label + ' 的备注' : '字段备注') + ' · ' + note.text,
    ...(row.sourceComments ?? []).map((source) => '来源备注 · ' + source.label + ' · ' + source.text),
    fields.value!.expression(row),
    row.issue,
    (row.tableOnly || row.incompleteDownstream) && '仅表级依赖，列映射未解析',
    row.transformation,
    row.pending && '来源待定',
  ]
    .filter(Boolean)
    .join('\n')
}
function previewLabel(name: string, comment?: string) {
  if (!comment || props.labelMode === 'name') return name
  return props.labelMode === 'comment' ? comment : name + ' ' + comment
}
const cards = computed(() =>
  graph.value.nodes.map(({ node, x, y, rows, height }) => {
    const columns = node.metadata?.columns
    const comment = node.metadata?.comment?.trim()
    const name = objectName(node)
    const projection = props.fieldData?.rows.get(node.id)
    const list = projection ?? node.fields
    const fieldSummary = columns
      ? columns.slice(0, 2).map((col) => previewLabel(col.name, col.comment?.trim()))
      : projection
        ? projection.slice(0, 2).map((row) => previewLabel(row.name, row.comment?.text))
        : list.slice(0, 2).map((field) => field.name)
    const kind = node.metadata?.kind ?? (node.kind === 'table' ? 'source' : node.kind)
    return {
      node,
      x,
      y,
      rows,
      position: { left: x + 'px', top: y + 'px', width: nodeWidth + 'px', height: height + 'px' },
      ...kinds[kind],
      label:
        node.write && kind !== 'view'
          ? props.edges.some((e) => e.from === node.id)
            ? '中间表'
            : '写入目标'
          : node.materialized
            ? '物化视图'
            : kinds[kind].label,
      name,
      // The database panel already identifies this MySQL database.
      // Preserve cross-database qualifiers and PostgreSQL schemas.
      qualifier: [node.database, node.schema]
        .filter((part) => part && part !== props.currentDatabase)
        .join('.'),
      subject: node.name + (node.version ? ' · ' + node.version : ''),
      comment,
      title: [
        name,
        comment,
        node.issue,
        node.incompleteDownstream && '部分视图依赖仅提供表级关系',
        node.write && node.write + ' · 第 ' + node.statement + ' 句',
      ]
        .filter(Boolean)
        .join('\n'),
      count:
        columns && !compact.value
          ? columns.length
          : list.some((field) => field.name === '*')
            ? null
            : list.length,
      fieldSummary: fieldSummary.join(', '),
    }
  }),
)

const {
  canvas,
  size,
  view,
  fitScale,
  frame,
  manual,
  scaleAt,
  gliding,
  wheel,
  startPan,
  pan,
  key,
  keepVisible,
} = useViewport(48, fit, zoom, refit)
function refit() {
  if (collapseMode.value === 'manual') frame(graph.value)
  else fit()
}
const scene = ref<HTMLElement>()
watch(
  [reducedMotion, () => props.hiddenCtes.size, compact, () => props.isolated, perLayer],
  ([reduce], [wasReduced], cleanup) => {
    if (reduce || wasReduced || !scene.value) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    void moveCards(scene.value, controller.signal)
  },
)
const minScale = computed(() => Math.min(0.25, fitScale(graph.value)))
const maxScale = 2.5
const collapseBelow = 0.4
const canCollapse = computed(() => !!fields.value && !props.isolated)
const clipped = computed(
  () =>
    size.height > 58 &&
    (view.x < -1 ||
      view.y < -1 ||
      view.x + graph.value.width * view.scale > size.width + 1 ||
      view.y + graph.value.height * view.scale > size.height - 47),
)
const hideMap = ref<boolean>()
const mapClosed = computed(() => hideMap.value ?? (size.width < 560 || size.height < 210))
function unknown(row: FieldRow, direction: Direction) {
  return (
    !!row.issue ||
    (direction === 'up' ? row.tableOnly || row.pending : row.incompleteDownstream) ||
    fields.value?.influences.some((i) =>
      direction === 'down' ? i.source === row : i.targets.includes(row),
    )
  )
}

function fit() {
  if (!size.width) return
  collapseMode.value = canCollapse.value && fitScale(detailed.value) < collapseBelow ? 'auto' : undefined
  const scale = fitScale(graph.value)
  frame(graph.value, !compact.value && props.activeRow ? Math.max(0.72, scale) : scale)
  if (props.activeRow) locate(props.activeRow)
  gliding.value = false
}
function collapse() {
  collapseMode.value = 'manual'
  frame(graph.value)
}
function expand(scale = 1, x?: number, y?: number) {
  const anchor =
    x == null || y == null
      ? undefined
      : graph.value.nodes.find((card) => {
          const left = view.x + card.x * view.scale
          const top = view.y + card.y * view.scale
          return (
            x >= left &&
            x <= left + nodeWidth * view.scale &&
            y >= top &&
            y <= top + card.height * view.scale
          )
        })
  const id = anchor?.node.id ?? props.activeRow?.nodeId ?? props.selected
  collapseMode.value = undefined
  frame(graph.value, scale)
  manual()
  const card = graph.value.nodes.find((item) => item.node.id === id)
  if (!card) return
  const row = props.activeRow
  const offset =
    row && row.nodeId === id
      ? fieldHeader + ((graph.value.positions.get(row) ?? row.index) + 0.5) * fieldHeight
      : fieldHeader / 2
  if (anchor) {
    view.x =
      Math.max(0, Math.min(size.width - nodeWidth * scale, x! - (nodeWidth * scale) / 2)) - card.x * scale
    view.y = Math.max(24, Math.min(size.height - 72, y!)) - (card.y + offset) * scale
  } else keepVisible(card.x, card.y + offset - fieldHeight / 2, nodeWidth, fieldHeight)
}
function zoom(scale: number, x?: number, y?: number) {
  if (compact.value && scale > fitScale(graph.value)) return expand(0.85, x, y)
  if (canCollapse.value && !compact.value && scale < collapseBelow) return collapse()
  scaleAt(Math.min(maxScale, Math.max(minScale.value, scale)), x, y)
}
function reveal(e: FocusEvent, x: number, y: number, height = nodeHeight, width = nodeWidth) {
  if ((e.target as HTMLElement).matches(':focus-visible')) keepVisible(x, y, width, height)
}
function locate(row?: FieldRow) {
  const card = graph.value.nodes.find((v) => v.node.id === (row?.nodeId ?? props.selected))
  if (!card) return
  const before = view.x
  gliding.value = !reducedMotion.value
  if (!row || compact.value)
    keepVisible(card.x, card.y, nodeWidth, !compact.value && fields.value ? fieldHeader : card.height)
  else
    keepVisible(
      card.x,
      card.y + fieldHeader + graph.value.positions.get(row)! * fieldHeight,
      nodeWidth,
      fieldHeight,
    )
  // At either end of the chain, use the space beside the selection for its neighbors.
  const overflow = graph.value.width * view.scale - size.width
  if (view.x !== before && overflow > 0) view.x = Math.max(-overflow - 14, Math.min(14, view.x))
}
onMounted(() => {
  motionPreference.onchange = (event) => (reducedMotion.value = event.matches)
})
onBeforeUnmount(() => {
  motionPreference.onchange = null
})
watch(
  () => props.nodes,
  () => (perLayer.value = 4),
)
watch(
  () => props.hiddenCtes,
  (hidden, previous) => {
    if (hidden.size > previous.size) expandedPath.value.clear()
    refit()
  },
)
watch(
  [() => props.nodes, fields, () => props.isolated, () => props.vertical, () => props.depth, perLayer],
  fit,
)
watch(
  () => props.selected,
  () => {
    if (display.value.hidden || props.depth > 0) refit()
    else if (!props.activeRow) locate()
  },
)
watch(
  () => props.reorderRows,
  () => {
    if (props.activeRow) locate(props.activeRow)
  },
)
// Opening a side panel narrows a manually zoomed view. Keep the selected card
// in sight without fitting the entire graph or changing the vertical position.
watch(
  () => size.width,
  (width, previous) => {
    if (width >= previous) return
    const card = graph.value.nodes.find((v) => v.node.id === props.selected)
    if (!card) return
    const left = view.x + card.x * view.scale
    const cardWidth = nodeWidth * view.scale
    const margin = Math.min(14, (width - cardWidth) / 2)
    view.x += Math.max(margin - left, Math.min(0, width - margin - left - cardWidth))
    gliding.value = false
  },
)
watch(
  () => props.activeRow,
  async (row, old) => {
    if (!row) return
    if (!compact.value && view.scale < 0.7 && size.width <= 580) frame(graph.value, 0.75)
    locate(row)
    if (old && row.nodeId === old.nodeId && row.name === old.name) gliding.value = false
    if (document.activeElement?.closest('.flow-canvas,.lineage-editor')) return
    await nextTick()
    canvas.value
      ?.querySelector<HTMLElement>(
        compact.value ? '.card[aria-pressed="true"]' : '.field-row[aria-pressed="true"]',
      )
      ?.focus({ preventScroll: true })
  },
)
</script>

<template>
  <div
    ref="canvas"
    class="lineage-graph"
    :class="{ gliding }"
    role="region"
    aria-label="血缘画布"
    tabindex="0"
    :style="{ backgroundPosition: `${view.x}px ${view.y}px` }"
    @pointerdown="startPan"
    @pointermove="pan"
    @wheel.prevent="wheel"
    @keydown="key"
  >
    <div
      v-if="size.width"
      ref="scene"
      class="scene"
      :class="{ overview: view.scale < 0.78, compact, tracing: trace }"
      :style="{
        '--zoom': view.scale,
        '--header-height': fieldHeader + 'px',
        '--row-height': fieldHeight + 'px',
        width: graph.width + 'px',
        height: graph.height + 'px',
        transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
      }"
    >
      <svg
        v-memo="[paintedPaths, trace, flowing, preview, inspecting, dense]"
        class="wires"
        aria-hidden="true"
        :class="{
          focused: trace || (!fields && selected),
          tracing: trace,
          dense,
          inspecting,
          routed: !compact && nextOnPath.size,
        }"
      >
        <defs>
          <marker
            v-for="source in ['sql', 'database', 'uncertain', 'conditional']"
            :key="source"
            :id="marker + source"
            :class="source"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0 0 8 4 0 8 1.5 4Z" />
          </marker>
        </defs>
        <g
          v-for="{ edge, d, i, adjacent, route } in paintedPaths"
          :key="i"
          class="wire"
          :class="[
            edge.origin,
            { uncertain: edge.unverified, conditional: edge.role },
            { adjacent, route },
            { touching: inspecting && (edge.source === preview || edge.target === preview) },
          ]"
        >
          <path class="wire-hit" :d @pointerdown.stop @click.stop="emit('edge', edge.to, edge.target, edge.from, edge.source)">
            <title>
              {{ evidenceFor(evidenceIndex, edge) }} ·
              {{
                edge.unverified
                  ? '目录未核实'
                  : edge.role || edge.target?.transformation || '查看目标与来源'
              }}
            </title>
          </path>
          <path v-if="!edge.role && (dense || route)" class="clearance" :d />
          <path
            class="edge"
            :d
            :marker-end="`url(#${marker}${edge.unverified ? 'uncertain' : edge.role ? 'conditional' : edge.origin || 'sql'})`"
          />
          <g
            v-if="flowing && !edge.unverified && (!trace || adjacent) && !(edge.role && dense)"
            class="flow"
            :style="{ animationDelay: `${-i * 0.47}s` }"
          >
            <path class="halo" :d />
            <path :d />
          </g>
        </g>
      </svg>
      <button
        v-for="{ edge, key: pathKey, label, x, y, title } in badges"
        :key="pathKey"
        type="button"
        class="cte-badge"
        :class="{ involved: tracedEdges.has(pathKey) }"
        :style="{ left: x + 'px', top: y + 'px' }"
        :title
        :aria-label="title"
        aria-expanded="false"
        @focus="reveal($event, x - 54, y - 12, 24, 108)"
        @click="revealPath(edge)"
      >
        <ChevronsLeftRight aria-hidden="true" />
        {{ label }}
      </button>
      <template
        v-for="{
          node,
          x,
          y,
          icon,
          label,
          name,
          qualifier,
          subject,
          comment,
          title,
          count,
          fieldSummary,
          rows,
          position,
        } in cards"
        :key="node.id"
        v-memo="[cards, selected, labelMode, trace, activeRow, preview]"
      >
        <div
          v-if="rows"
          class="field-card"
          :class="[node.origin, { selected: selected === node.id, involved: tracedObjects.has(node.id) }]"
          :data-node="node.id"
          :style="position"
        >
          <button
            type="button"
            class="field-head"
            :aria-label="name"
            :aria-pressed="selected === node.id"
            :aria-description="comment || node.issue"
            :title
            @click="emit('select', node.id)"
            @focus="reveal($event, x, y, fieldHeader)"
          >
            <component :is="icon" aria-hidden="true" />
            <span class="heading">
              <strong v-if="labelMode === 'comment' && comment" class="name">{{ comment }}</strong>
              <strong v-else class="field-name" :class="{ wrapped: labelMode !== 'both' || !comment }">
                <span v-if="qualifier" class="name schema">{{ qualifier }}.</span>
                <span class="name">{{ subject }}</span>
              </strong>
              <small v-if="labelMode === 'both' && comment" class="name remark">{{ comment }}</small>
            </span>
            <small class="kind-label" :class="{ amber: node.issue }">
              {{
                node.issue
                  ? '未匹配'
                  : node.origin && node.incompleteDownstream && !node.fromView
                    ? '仅表级'
                    : label
              }}
            </small>
          </button>
          <div
            v-for="(row, index) in rows"
            :key="row.index"
            class="field-slot"
            :class="{ current: activeRow === row }"
          >
            <button
              type="button"
              class="field-row"
              @mouseenter="emit('preview', row)"
              @mouseleave="emit('preview')"
              :class="{
                preview: preview === row,
                linked: trace?.rows.has(row),
                output: fields?.down.has(row),
              }"
              :aria-label="'字段 ' + fields!.label(row)"
              :aria-pressed="row === activeRow"
              :aria-description="row.comment?.text"
              :title="fieldTitle(row)"
              @click="emit('select', node.id, row === activeRow ? undefined : row)"
              @focus="reveal($event, x, y + fieldHeader + index * fieldHeight, fieldHeight)"
            >
              <span v-if="labelMode === 'comment' && row.comment" class="name">{{ row.comment.text }}</span>
              <code v-else class="name">{{ row.name }}</code>
              <KeyRound v-if="row.column?.pk" class="amber" aria-label="主键" />
              <small v-if="labelMode === 'both' && row.comment" class="name remark">
                {{ row.comment.text }}
              </small>
              <small v-if="row.issue" class="amber">{{ row.issue }}</small>
              <small v-else-if="row.name === '*' || row.pending" class="amber">
                {{ row.name === '*' ? '未展开' : '待定' }}
              </small>
              <small
                v-else-if="row.transformation === '行数统计'"
                class="sub"
                title="对当前行集计数，不从某个字段直接取值"
              >
                行数统计
              </small>
              <span v-else-if="row.column" class="type-space">
                <small class="name type">{{ row.column.ty }}</small>
              </span>
              <small v-else-if="row.expanded" class="green">已展开</small>
            </button>
            <template v-for="({ label, icon }, direction) in directions" :key="direction">
              <button
                v-if="fields?.[direction].has(row)"
                type="button"
                class="jump"
                :class="direction"
                :title="jumpTitle(row, direction)"
                :aria-label="label + ' ' + fields.label(row)"
                :aria-haspopup="fields[direction].get(row)!.length > 1 ? 'dialog' : undefined"
                @focus="reveal($event, x, y + fieldHeader + index * fieldHeight, fieldHeight)"
                @click="emit('jump', row, direction)"
              >
                <span>{{ fields[direction].get(row)!.length }}</span>
                <component :is="icon" aria-hidden="true" />
              </button>
            </template>
          </div>
          <div v-if="!rows.length" class="no-fields">未列出字段</div>
        </div>
        <button
          v-else
          type="button"
          class="card"
          :class="[node.origin, { involved: tracedObjects.has(node.id) }]"
          :data-node="node.id"
          :style="position"
          :aria-label="name"
          :aria-pressed="selected === node.id"
          :aria-description="comment || node.issue"
          :title="compact && count !== 0 ? title + ' · 点击选择字段' : title"
          @click="compact && count !== 0 ? emit('browse', node.id) : emit('select', node.id)"
          @focus="reveal($event, x, y)"
        >
          <span class="kind">
            <component :is="icon" aria-hidden="true" />
            {{ label }}
            <span v-if="node.issue" class="issue">未匹配</span>
            <span v-else-if="node.metadata && !node.origin" class="enriched">已补充</span>
          </span>
          <strong class="object">
            <span v-if="labelMode === 'comment' && comment">{{ comment }}</span>
            <template v-else>
              <span v-if="qualifier" class="schema">{{ qualifier }}.</span>
              <span>{{ subject }}</span>
              <span v-if="labelMode === 'both' && comment" class="remark">{{ comment }}</span>
            </template>
          </strong>
          <span class="fields">
            <span v-if="compact && count != null">{{ count }} 个字段</span>
            <span v-else-if="node.metadata">DB · {{ count }} 个字段</span>
            <span v-else-if="count === null">字段未展开</span>
            <span v-else-if="count">{{ count }} 个字段</span>
            <span v-else>未列出字段</span>
            <span v-if="!compact" class="field-summary" :title="fieldSummary">{{ fieldSummary }}</span>
          </span>
        </button>
      </template>
    </div>
    <button
      class="load-more"
      v-if="display.hidden"
      @click="
        display.moreBranches ? (perLayer += 4) : emit('depth', display.depth >= 3 ? 0 : display.depth + 1)
      "
      :title="'显示更多同层分支，深层对象可调整层数或点击节点继续查看'"
    >
      还有 {{ display.hidden }} 个对象 ·
      {{ display.moreBranches ? '展开更多' : display.depth >= 3 ? '显示全部' : '再看一层' }}
    </button>
    <Transition name="map">
      <LineageMap
        v-if="clipped && !mapClosed"
        :graph
        :view
        :size
        :selected
        :traced="tracedObjects"
        :active="activeRow"
        @move="
          (x, y) => {
            manual()
            view.x = x
            view.y = y
          }
        "
        @hide="hideMap = true"
      />
    </Transition>
    <button
      v-if="clipped && mapClosed"
      class="icon show-map"
      aria-label="显示小地图"
      title="显示小地图"
      @click="hideMap = false"
    >
      <MapIcon />
    </button>
    <div v-if="activeRow && fields" class="controls neighbors" role="group" aria-label="直接关联字段">
      <template v-for="({ label }, key) in directions" :key="key">
        <span v-if="key === 'down'" class="divider" />
        <button
          type="button"
          :disabled="!counts[key]"
          :title="jumpTitle(activeRow, key)"
          :aria-label="`直接${label} ${counts[key]} 个字段`"
          :aria-haspopup="counts[key] > 1 ? 'dialog' : undefined"
          @click="emit('jump', activeRow, key)"
        >
          <ChevronLeft v-if="key === 'up'" />
          {{ label }}
          <strong>{{ counts[key] || (unknown(activeRow, key) ? '—' : 0) }}</strong>
          <ChevronRight v-if="key === 'down'" />
        </button>
      </template>
    </div>
    <div class="controls" role="group" aria-label="画布操作">
      <button
        v-if="canCollapse"
        class="icon"
        aria-label="折叠字段"
        :aria-pressed="compact"
        :title="compact ? '展开字段' : '折叠字段，查看全图'"
        @click="compact ? expand() : collapse()"
      >
        <ListCollapse />
      </button>
      <template v-if="graph.paths.length">
        <button
          type="button"
          class="icon"
          :title="flowAction"
          :aria-label="flowAction"
          @click="w.lineageFlow = !flowing"
        >
          <Pause v-if="flowing" />
          <Play v-else />
        </button>
        <span class="divider" />
      </template>
      <button
        type="button"
        class="icon"
        title="缩小 (-)"
        aria-label="缩小"
        :disabled="view.scale <= minScale"
        @click="zoom(view.scale / 1.2)"
      >
        <Minus />
      </button>
      <button
        type="button"
        class="percent"
        :title="compact ? '当前为概览，点击按实际大小展开字段' : '实际大小'"
        aria-label="实际大小"
        @click="compact ? expand() : zoom(1)"
      >
        {{ compact && view.scale >= fitScale(graph) ? '概览' : Math.round(view.scale * 100) + '%' }}
      </button>
      <button
        type="button"
        class="icon"
        title="放大 (+)"
        aria-label="放大"
        :disabled="view.scale >= maxScale"
        @click="zoom(view.scale * 1.2)"
      >
        <Plus />
      </button>
      <span class="divider" />
      <button type="button" class="icon" title="适应画布 (0)" aria-label="适应画布" @click="fit">
        <Scan />
      </button>
    </div>
  </div>
</template>

<style scoped>
.lineage-graph {
  --ink: var(--blue);
  flex: 1;
  min-height: 0;
  min-width: 0;
  position: relative;
  overflow: clip;
  cursor: grab;
  touch-action: none;
  background: var(--chrome)
    radial-gradient(circle, color-mix(in srgb, var(--strong) 70%, transparent) 0.8px, transparent 1px) 0 0 /
    17px 17px;
}
.lineage-graph:active {
  cursor: grabbing;
}
.lineage-graph:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: -2px;
}
.database {
  --ink: color-mix(in srgb, var(--green) 70%, var(--cyan));
}
.scene {
  position: absolute;
  transform-origin: 0 0;
}
@media (prefers-reduced-motion: no-preference) {
  .map-enter-active,
  .map-leave-active {
    transition: opacity var(--fold-motion);
  }
  .map-enter-from,
  .map-leave-to {
    opacity: 0;
    pointer-events: none;
  }
  .gliding .scene {
    transition: transform 230ms ease-out;
  }
  .gliding {
    transition: background-position 230ms ease-out;
  }
}
svg.wires {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
marker {
  fill: var(--ink);
}
.wire {
  fill: none;
  stroke: var(--ink);
}
.cte-badge {
  position: absolute;
  transform: translate(-50%, -50%);
  border-radius: 15px;
  border: 1px solid color-mix(in srgb, var(--blue) 42%, var(--line));
  background: var(--raised);
  color: var(--blue);
  font-size: clamp(11px, 11px / var(--zoom), 14px);
  height: 24px;
  gap: 3px;
  padding: 0 8px;
  white-space: nowrap;
}
.cte-badge svg {
  width: 13px;
  height: 13px;
}
.overview .cte-badge svg {
  display: none;
}
.cte-badge:hover {
  background: var(--select);
  border-color: var(--blue);
}
.edge {
  stroke-width: 1.7;
  opacity: 0.72;
}
.clearance {
  stroke: var(--chrome);
  stroke-width: 5.5;
  pointer-events: none;
}
.inspecting .wire:not(.touching) {
  opacity: 0.14;
}
.inspecting .touching .edge {
  opacity: 1;
  stroke-width: 2.6;
}
.dense .wire.conditional:not(.adjacent) .edge {
  stroke-width: 1.3;
  opacity: 0.48;
}
.dense.tracing .wire.conditional:not(.adjacent) .edge {
  opacity: 0.12;
}
.database .edge {
  stroke-dasharray: 5 4;
}
.focused .wire:not(.adjacent) .edge {
  opacity: 0.32;
}
.adjacent .edge {
  stroke-width: 2.5;
  opacity: 1;
}
/* A round dash travels one repeat per cycle, at the same speed on every path. */
.flow {
  --diameter: clamp(4px, 6px / var(--zoom), 9px);
  --spacing: 90px;
  stroke-dasharray: 0 var(--spacing);
  stroke-linecap: round;
  stroke-width: var(--diameter);
  animation: flow 1.8s linear infinite;
}
.flow .halo {
  stroke-width: calc(2 * var(--diameter));
  stroke-opacity: 0.2;
}
.dense .flow {
  --diameter: 4px;
  --spacing: 176px;
  animation-duration: 3.4s;
}
.dense .flow .halo {
  stroke-opacity: 0.11;
}
.focused .wire:not(.adjacent) .flow {
  opacity: 0.5;
}
.tracing .wire:not(.adjacent) .flow {
  display: none;
}
.tracing .wire:not(.adjacent) .edge {
  opacity: 0.2;
}
.routed .adjacent:not(.route) .edge {
  stroke-width: 1.8;
  opacity: 0.6;
}
.routed .adjacent:not(.route) .flow {
  opacity: 0.55;
}
@keyframes flow {
  to {
    stroke-dashoffset: calc(-1 * var(--spacing));
  }
}
.field-card {
  position: absolute;
  background: var(--raised);
  box-shadow: 0 2px 5px #10131e0a;
  outline: 1px solid color-mix(in srgb, var(--ink) 36%, var(--line));
  border-radius: 9px;
  font-size: clamp(12px, 11px / var(--zoom), 18px);
}
.field-card.database {
  outline-style: dashed;
}
.field-card.selected {
  outline-color: var(--ink);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 14%, transparent);
}
.field-card button {
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  gap: 7px;
  padding: 0 12px;
  border-radius: 0;
}
.field-card .field-head {
  height: var(--header-height);
  border-radius: 9px 9px 0 0;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--ink) 5%, var(--raised));
}
.field-head svg {
  color: var(--ink);
  width: 1.15em;
  height: 1.15em;
}
.field-head strong {
  font-size: 1.08em;
}
.field-name {
  display: flex;
  min-width: 0;
  line-height: 1.05;
}
.field-name.wrapped {
  flex-wrap: wrap;
}
.field-name .schema {
  color: var(--sub);
  font-weight: 500;
}
.heading {
  display: grid;
  min-width: 0;
  line-height: 1.15;
  gap: 1px;
}
.field-card small {
  margin-left: auto;
  font-size: 0.9em;
}
.field-card .remark,
.object .remark {
  margin-left: 0;
  font-weight: 400;
  font-size: 0.9em;
  color: var(--sub);
}
.field-card .field-row {
  gap: 5px;
}
.field-row .remark,
.object .remark {
  max-width: 50%;
}
.field-row .type-space {
  container: type-space / inline-size;
  min-width: 0;
  flex: 1 0 0;
  max-width: 38%;
  margin-left: auto;
}
.type {
  display: block;
  text-align: right;
}
@container type-space (max-width: 48px) {
  .type {
    display: none;
  }
}
.field-slot,
.field-row,
.no-fields {
  height: var(--row-height);
  position: relative;
}
/* Follow the card's lower corners without clipping the jump buttons outside it. */
.field-slot:last-child .field-row {
  border-radius: 0 0 5px 5px;
}
.field-card .jump {
  --size: clamp(16px, 18px / var(--zoom), 24px);
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: auto;
  min-width: var(--size);
  height: var(--size);
  justify-content: center;
  padding: 0 4px;
  border-radius: var(--size);
  box-shadow: 0 0 0 1.5px var(--chrome);
  font-size: calc(var(--size) * 0.6);
  line-height: 1;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--contrast);
  background-color: var(--ink);
  opacity: 0;
  pointer-events: none;
}
.field-card .jump.up {
  right: calc(100% - 5px);
}
.field-card .jump.down {
  left: calc(100% - 5px);
}
.jump::before {
  content: '';
  position: absolute;
  inset: -3px;
}
.field-card .jump svg {
  position: absolute;
  width: calc(var(--size) * 0.78);
  height: calc(var(--size) * 0.78);
  stroke-width: 2.5;
  opacity: 0;
}
.field-slot.current .jump {
  pointer-events: auto;
}
.field-slot:hover .jump,
.field-slot:has(.jump:focus-visible) .jump {
  opacity: 1;
  pointer-events: auto;
}
.jump:hover span {
  opacity: 0;
}
.field-card .jump:hover svg {
  opacity: 1;
}
.field-card .jump:is(:hover, :focus-visible) {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 20%, var(--raised));
  background: color-mix(in srgb, var(--ink) 85%, var(--fg));
}
.no-fields {
  padding: 0 12px;
  color: var(--sub);
  line-height: var(--row-height);
}
.field-row code {
  font-family: var(--mono);
}
.field-row svg {
  width: 1em;
  height: 1em;
}
.field-row.output::after {
  content: '';
  position: absolute;
  right: -3px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink);
}
.field-row.linked {
  color: var(--ink);
  background-color: color-mix(in srgb, var(--ink) 8%, var(--raised));
}
.field-card .field-row[aria-pressed='true'] {
  background: color-mix(in srgb, var(--ink) 16%, var(--raised));
  color: var(--ink);
  font-weight: 650;
}
.field-row[aria-pressed='true'] small {
  font-weight: 450;
}
.overview .field-card .type-space,
.overview .field-head .kind-label:not(.amber) {
  display: none;
}
.overview .heading {
  font-size: 0.9em;
}
.card {
  position: absolute;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  padding: 9px 12px;
  background: var(--raised);
  border: 1px solid color-mix(in srgb, var(--ink) 55%, var(--line));
  border-radius: 9px;
  box-shadow: 0 2px 5px #10131e0a;
  text-align: left;
}
.card.database {
  border-style: dashed;
}
.card:is(:hover, [aria-pressed='true']) {
  background: color-mix(in srgb, var(--ink) 5%, var(--raised));
  border-color: var(--ink);
}
.card[aria-pressed='true'] {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 15%, transparent);
}
.card:focus-visible {
  outline-offset: 2px;
}
.kind,
.fields,
.object {
  display: flex;
  align-items: center;
}
.kind {
  gap: 5px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 550;
}
.kind svg,
.controls svg {
  width: 14px;
  height: 14px;
}
.issue,
.enriched {
  margin-left: auto;
  color: var(--amber);
  font-size: 11px;
}
.enriched {
  color: var(--green);
}
.object {
  font-size: 14px;
}
.object span,
.field-summary {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.object .schema,
.field-name .schema {
  flex-shrink: 4;
}
.overview .object .schema + span {
  flex-shrink: 0;
  max-width: 100%;
}
.object .remark {
  margin-left: 7px;
}
.fields {
  gap: 9px;
  color: var(--sub);
  font-size: 11px;
}
.field-summary {
  font-family: var(--mono);
}
.overview .fields {
  display: none;
}
.compact .fields {
  display: flex;
  font-size: min(20px, 11px / var(--zoom));
}
.compact.overview .kind {
  display: none;
}
.compact .card {
  gap: 5px;
}
.tracing :is(.field-card, .card, .cte-badge):not(.involved) {
  opacity: 0.53;
}
.tracing :is(.field-card, .card, .cte-badge):hover {
  opacity: 1;
}
.compact .involved {
  border-color: var(--ink);
}
.compact .involved[aria-pressed='true'] {
  background: var(--select);
  color: var(--ink);
}
.show-map {
  position: absolute;
  bottom: 51px;
  right: 10px;
  background: var(--raised);
  border: 1px solid var(--line);
}
.controls [aria-pressed='true'] {
  color: var(--blue);
  background: var(--select);
}
.overview .object {
  font-size: min(26px, 12px / var(--zoom));
}
.overview .kind {
  font-size: min(20px, 10px / var(--zoom));
}
.overview .kind svg {
  height: 1em;
  width: 1em;
}
.overview .issue,
.overview .enriched {
  font-size: 0.9em;
}
.overview .card {
  line-height: 1.2;
  padding: 6px 9px;
  border-width: 2px;
}
.overview .edge {
  vector-effect: non-scaling-stroke;
}
.controls {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--raised);
  box-shadow: 0 1px 5px #10131e0d;
  cursor: default;
}
.controls .divider {
  margin: 0 3px;
}
.controls.neighbors {
  left: 10px;
  right: auto;
}
.neighbors button {
  height: 26px;
  font-size: 12px;
  gap: 5px;
  padding: 0 7px;
}
.neighbors strong {
  min-width: 1.2em;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--blue);
}
.neighbors svg {
  color: var(--sub);
}
.neighbors button:disabled strong {
  color: inherit;
}
.neighbors button:hover:not(:disabled) {
  color: var(--blue);
  background: var(--select);
}
.neighbors button:hover svg {
  color: inherit;
}
@container (max-width: 455px) {
  .controls {
    gap: 0;
    right: 6px;
  }
  .controls.neighbors {
    left: 6px;
  }
  .controls .icon {
    width: 23px;
  }
  .neighbors button {
    padding-inline: 4px;
    gap: 3px;
  }
}
.percent {
  width: 44px;
  height: 26px;
  font: 11px var(--mono);
}
.wire-hit {
  pointer-events: stroke;
  cursor: pointer;
  stroke: transparent;
  stroke-width: 14;
}
.wire:hover .edge {
  stroke-width: 3.5;
  opacity: 1;
}
.conditional {
  --ink: var(--amber);
}
.uncertain {
  --ink: var(--red, var(--amber));
}
.wire.conditional .edge {
  stroke: var(--ink);
  stroke-dasharray: 2 4;
}
.wire.uncertain .edge {
  stroke: var(--ink);
  stroke-dasharray: 7 4 1 4;
}
.field-row.preview {
  box-shadow: inset 0 0 0 2px var(--blue);
}
.load-more {
  position: absolute;
  top: 8px;
  left: 10px;
  background: var(--raised);
  border: 1px solid var(--line);
  color: var(--blue);
  font-size: 12px;
  padding: 6px 9px;
  border-radius: 7px;
}
.wire.uncertain .edge {
  opacity: 0.8 !important;
}
</style>
