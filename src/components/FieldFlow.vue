<script setup lang="ts">
import { computed, useId, watch } from 'vue'
import type { FieldGraph, FieldRow, FieldTrace } from '../lineage/fields'
import { layoutGraph, flowSize } from '../lineage/layout'
import { objectName, type DiagramNode } from '../lineage/model'
import { useViewport } from '../lineage/viewport'

const props = defineProps<{
  nodes: DiagramNode[]
  fields: FieldGraph
  trace: FieldTrace
  active: FieldRow
  reorderRows: boolean
}>()
defineEmits<{ inspect: [row: FieldRow] }>()
const marker = useId()
const short = { ...flowSize, gap: 6, header: 19, row: 20 }
const small = { ...short, width: 112, gutter: 26 }
const { view, size, fitScale, frame, scaleAt, wheel, startPan, pan, key, keepVisible } = useViewport(
  0,
  reset,
  zoom,
)
const box = computed(() => {
  if (size.width < 610 && (size.width < 405 || props.trace.rows.size > 2)) return small
  return size.height < 103 ? short : flowSize
})
const graph = computed(() =>
  layoutGraph(props.nodes, [], props.fields, props.trace, box.value, false, props.reorderRows),
)

function reveal(row: FieldRow) {
  const card = graph.value.nodes.find((entry) => entry.node.id === row.nodeId)
  if (!card) return
  const { header, row: height, width } = box.value
  const top = card.y + graph.value.positions.get(row)! * height
  keepVisible(card.x, top, width, height + header)
  // When the target is at one end of a long trace, keep the neighboring steps in view.
  const right = size.width - graph.value.width * view.scale
  const bottom = size.height - graph.value.height * view.scale
  if (right < 0) view.x = Math.max(right - 6, Math.min(6, view.x))
  if (bottom < 0) view.y = Math.max(bottom - 4, Math.min(4, view.y))
}
function reset() {
  // A big trace opens at a legible size. Fitting every branch is explicit.
  frame(graph.value, Math.max(box.value === small ? 0.78 : 0.92, fitScale(graph.value)))
  reveal(props.active)
}
function fit() {
  frame(graph.value)
}
function zoom(scale: number, x?: number, y?: number) {
  scaleAt(Math.min(2.5, Math.max(Math.min(0.3, fitScale(graph.value)), scale)), x, y)
}
watch(graph, reset)
watch(() => props.active, reveal)
defineExpose({ view, fit, zoom })
</script>

<template>
  <div
    ref="canvas"
    class="flow-canvas"
    role="region"
    aria-label="字段流向图"
    tabindex="0"
    :style="{ '--head': box.header + 'px', '--row': box.row + 'px' }"
    @pointerdown="startPan"
    @pointermove="pan"
    @wheel.prevent="wheel"
    @keydown="key"
  >
    <div
      class="flow-scene"
      :style="{
        width: graph.width + 'px',
        height: graph.height + 'px',
        transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
      }"
    >
      <svg aria-hidden="true">
        <defs>
          <marker
            v-for="kind in ['sql', 'database']"
            :id="marker + kind"
            :key="kind"
            :class="kind"
            markerWidth="7"
            markerHeight="7"
            refX="6"
            refY="3.5"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0 0 7 3.5 0 7 1.5 3.5Z" fill="currentColor" />
          </marker>
        </defs>
        <path
          v-for="({ d, edge }, i) in graph.paths"
          :key="i"
          :d
          :class="edge.origin"
          :marker-end="`url(#${marker}${edge.origin || 'sql'})`"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        />
      </svg>
      <div
        v-for="{ node, x, y, rows, height } in graph.nodes"
        :key="node.id"
        class="flow-node"
        :class="[node.origin, { active: node.id === active.nodeId }]"
        :style="{ left: x + 'px', top: y + 'px', width: box.width + 'px', height: height + 'px' }"
      >
        <div class="name" :title="objectName(node)">{{ objectName(node) }}</div>
        <button
          v-for="row in rows"
          :key="row.index"
          :aria-label="'查看流向 ' + objectName(node) + ' 的 ' + fields.columnLabel(row)"
          :aria-pressed="row === active"
          :title="
            [fields.label(row), row.comment?.text, fields.expression(row), row.pending && '来源待定']
              .filter(Boolean)
              .join('\n')
          "
          @focus="reveal(row)"
          @click="$emit('inspect', row)"
        >
          <code class="name">{{ fields.columnLabel(row) }}</code>
          <small v-if="row.pending || row.name === '*'" class="amber">
            {{ row.pending ? '待定' : '未展开' }}
          </small>
          <small v-else-if="row.comment" class="name">{{ row.comment.text }}</small>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.flow-canvas {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: clip;
  touch-action: none;
  cursor: grab;
  background: var(--stripe);
  border-bottom: 1px solid var(--line);
}
.flow-canvas:active {
  cursor: grabbing;
}
.flow-canvas:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: -2px;
}
.flow-scene,
.flow-node {
  position: absolute;
  transform-origin: 0 0;
  color: var(--blue);
}
svg {
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.database {
  color: var(--green);
}
svg > .database {
  stroke-dasharray: 5 3;
}
.flow-node {
  background: var(--raised);
  border-radius: 7px;
  outline: 1px solid color-mix(in srgb, currentColor 42%, var(--line));
  padding-bottom: 4px;
}
.flow-node.active {
  outline: 1.5px solid currentColor;
  box-shadow: 0 0 0 3px var(--select);
}
.flow-node > div {
  font-size: 12px;
  line-height: var(--head);
  padding: 0 10px;
  color: var(--sub);
}
button {
  width: 100%;
  padding: 0 10px;
  justify-content: flex-start;
  height: var(--row);
  border-radius: 0;
}
button:last-child {
  border-radius: 0 0 5px 5px;
}
button[aria-pressed='true'] {
  font-weight: 650;
  background: var(--select);
}
code {
  flex-shrink: 0;
  max-width: 100%;
  font: inherit;
  font-family: var(--mono);
}
small {
  margin-left: auto;
  max-width: 46%;
}
small.name {
  color: var(--sub);
}
</style>
