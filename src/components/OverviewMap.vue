<script setup lang="ts">
import { computed } from 'vue'
import { X } from '@lucide/vue'
const props = defineProps<{
  graph: { width: number; height: number; x?: number; y?: number }
  size: { width: number; height: number }
  view: { x: number; y: number; scale: number }
  label: string
}>()
const emit = defineEmits<{ move: [x: number, y: number]; hide: [] }>()
const screen = computed(() => ({
  x: -props.view.x / props.view.scale - (props.graph.x ?? 0),
  y: -props.view.y / props.view.scale - (props.graph.y ?? 0),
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
    offset(p.x - dx, screen.value.width, props.graph.width) - (props.graph.x ?? 0) * props.view.scale,
    offset(p.y - dy, screen.value.height, props.graph.height) - (props.graph.y ?? 0) * props.view.scale,
  )
}
</script>
<template>
  <div class="mini" role="group" :aria-label="label" @pointerdown.stop>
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
      <g :transform="`translate(${-(graph.x ?? 0)} ${-(graph.y ?? 0)})`"><slot /></g>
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
:slotted(rect),
:slotted(path) {
  vector-effect: non-scaling-stroke;
}
:slotted(rect) {
  fill: var(--strong);
  stroke: var(--sub);
}
:slotted(.related),
:slotted(.selected) {
  fill: color-mix(in srgb, var(--blue) 28%, var(--surface));
  stroke: var(--blue);
}
:slotted(.selected) {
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
