<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { resize } from '../work'

const props = defineProps<{ id: string; label: string; open: boolean; right?: boolean; inert?: boolean }>()
const width = defineModel<number>({ required: true })
const panel = ref<HTMLDivElement>()
const size = ref({ min: 0, max: 0, current: 0 })

// CSS may limit a saved width when the window narrows or another panel opens.
function measure() {
  const el = panel.value
  if (!el?.offsetWidth) return
  const style = getComputedStyle(el)
  const min = parseFloat(style.minWidth)
  size.value = {
    min,
    max: Math.max(min, Math.round(parseFloat(style.maxWidth))),
    current: el.offsetWidth,
  }
}
const observer = new ResizeObserver(([entry]) => {
  // WebKit can report 0×0 while a tab's stylesheet loads. Reading offsetWidth
  // then forces another layout during delivery. Wait for the measured box.
  if (entry.contentRect.width > 0) measure()
})
onMounted(() => observer.observe(panel.value!))
onBeforeUnmount(() => observer.disconnect())

function move(start: number, dx: number) {
  const { min, max } = size.value
  width.value = Math.max(min, Math.min(max, start + (props.right ? -dx : dx)))
}
function drag(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement
  handle.setPointerCapture(e.pointerId)
  measure()
  const start = size.value.current
  resize(e, (dx) => move(start, dx))
}
function nudge(dx: number) {
  measure()
  move(size.value.current, dx)
}
</script>

<template>
  <div class="panel-slot" :class="{ 'from-right': right, closed: !open }" :inert="!open || inert">
    <div ref="panel" :id class="side" :class="{ right }" :style="{ width: width + 'px' }">
      <slot />
      <div
        class="handle x"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        :aria-controls="id"
        :aria-label="label + '面板宽度'"
        :aria-valuemin="size.min"
        :aria-valuemax="size.max"
        :aria-valuenow="size.current"
        :aria-valuetext="size.current + ' 像素'"
        :title="'调整' + label + '面板宽度（拖动或按 ← →）'"
        @focus="measure"
        @pointerdown="drag"
        @keydown.left.prevent="nudge(-8)"
        @keydown.right.prevent="nudge(8)"
      />
    </div>
  </div>
</template>
