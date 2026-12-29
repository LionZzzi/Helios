<script setup lang="ts">
import { computed } from 'vue'
import { X } from '@lucide/vue'
import { fieldCenter, nodeWidth, type layoutGraph } from '../lineage/layout'
import type { FieldRow } from '../lineage/fields'

const props = defineProps<{
  graph: ReturnType<typeof layoutGraph>
  size: { width: number; height: number }
  view: { x: number; y: number; scale: number }
  selected: string
  active?: FieldRow
  traced: Set<string>
}>()
const emit = defineEmits<{ move: [x: number, y: number]; hide: [] }>()
const screen = computed(() => ({
  x: -props.view.x / props.view.scale,
  y: -props.view.y / props.view.scale,
  width: props.size.width / props.view.scale,
  height: (props.size.height - 48) / props.view.scale,
}))
const windowRect = computed(() => {
  const v = screen.value
  const x = Math.max(0, v.x)
  const y = Math.max(0, v.y)
  return {
    x,
    y,
    width: Math.max(0, Math.min(props.graph.width, v.x + v.width) - x),
    height: Math.max(0, Math.min(props.graph.height, v.y + v.height) - y),
  }
})
const activeLine = computed(() => {
  const row = props.active
  const pos = row && props.graph.positions.get(row)
  const card = props.graph.nodes.find((v) => v.node.id === props.selected)
  if (pos != null && card) return `M${card.x} ${card.y + fieldCenter(pos)} h${nodeWidth}`
})
// Draw one connection per object pair even on tables with thousands of columns.
const paths = computed(() => {
  const seen = new Set<string>()
  return props.graph.paths.filter(({ edge }) => {
    const pair = JSON.stringify([edge.from, edge.to])
    if (seen.has(pair)) return false
    seen.add(pair)
    return true
  })
})
function point(e: PointerEvent) {
  const bounds = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
  return {
    x: ((e.clientX - bounds.left) * props.graph.width) / bounds.width,
    y: ((e.clientY - bounds.top) * props.graph.height) / bounds.height,
  }
}
function offset(start: number, length: number, full: number) {
  return (
    (length >= full ? (length - full) / 2 : -Math.max(0, Math.min(full - length, start))) * props.view.scale
  )
}
let dx = 0
let dy = 0
function start(e: PointerEvent) {
  if (e.button || !e.isPrimary) return
  const p = point(e)
  const v = screen.value
  const inside = p.x >= v.x && p.y >= v.y && p.x <= v.x + v.width && p.y <= v.y + v.height
  dx = inside ? p.x - v.x : v.width / 2
  dy = inside ? p.y - v.y : v.height / 2
  ;(e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId)
  move(e)
}
function move(e: PointerEvent) {
  if (!(e.currentTarget as SVGSVGElement).hasPointerCapture(e.pointerId)) return
  const p = point(e)
  emit(
    'move',
    offset(p.x - dx, screen.value.width, props.graph.width),
    offset(p.y - dy, screen.value.height, props.graph.height),
  )
}
</script>
<template>
  <div class="mini" role="group" aria-label="血缘小地图" @pointerdown.stop>
    <svg
      :viewBox="`0 0 ${graph.width} ${graph.height}`"
      preserveAspectRatio="none"
      :style="{
        width: Math.min(size.width * 0.28, 164, Math.max(76, (graph.width / graph.height) * 94)) + 'px',
        height:
          Math.min((size.height - 58) * 0.6, 94, Math.max(46, (graph.height / graph.width) * 164)) + 'px',
      }"
      @pointerdown.prevent="start"
      @pointermove="move"
    >
      <path v-for="({ d }, i) in paths" :key="i" :d fill="none" stroke="var(--sub)" />
      <rect
        v-for="{ node, x, y, height } in graph.nodes"
        :key="node.id"
        :x
        :y
        :width="nodeWidth"
        :height
        :class="{ related: traced.has(node.id), selected: selected === node.id }"
      />
      <path v-if="activeLine" :d="activeLine" stroke="var(--blue)" stroke-width="3" />
      <rect class="window" v-bind="windowRect" />
    </svg>
    <button class="icon" title="隐藏小地图" aria-label="隐藏小地图" @click="emit('hide')"><X /></button>
  </div>
</template>
<style scoped>
.mini {
  position: absolute;
  right: 10px;
  bottom: 51px;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--raised);
  box-shadow: 0 1px 7px #10131e14;
  cursor: default;
}
svg {
  display: block;
  cursor: crosshair;
  touch-action: none;
}
svg:active {
  cursor: grabbing;
}
rect,
path {
  vector-effect: non-scaling-stroke;
}
rect {
  fill: var(--strong);
  stroke: var(--sub);
}
.related,
.selected {
  fill: color-mix(in srgb, var(--blue) 28%, var(--surface));
  stroke: var(--blue);
}
.selected {
  stroke-width: 2px;
}
.window {
  fill: color-mix(in srgb, var(--blue) 12%, transparent);
  stroke: var(--blue);
  stroke-width: 2px;
  cursor: grab;
}
.mini .icon {
  position: absolute;
  top: -7px;
  right: -6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--line);
  background: var(--raised);
}
.icon svg {
  width: 12px;
  height: 12px;
  cursor: pointer;
}
</style>
