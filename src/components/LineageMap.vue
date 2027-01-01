<script setup lang="ts">
import { computed } from 'vue'
import OverviewMap from './OverviewMap.vue'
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
</script>
<template>
  <OverviewMap
    :graph
    :size
    :view
    label="血缘小地图"
    @move="(x, y) => emit('move', x, y)"
    @hide="emit('hide')"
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
  </OverviewMap>
</template>
