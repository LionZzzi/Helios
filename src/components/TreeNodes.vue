<script setup lang="ts">
import { computed } from 'vue'
import { type Node, inlineGroup, nodeId, ordered } from '../objectTree'
import type { Profile } from '../types'
import Fold from './Fold.vue'

const props = defineProps<{ profile: Profile; nodes: Node[]; depth: number }>()
type Row = { node: Node; depth: number; status?: 'empty' | 'more' | 'error' }
defineSlots<{ default(row: Row): unknown }>()

// Keep descendants together so a branch opens with one transition, even on large pages.
const entries = computed(() =>
  ordered(props.profile, props.nodes).map((node) => {
    const inline = inlineGroup(props.profile, node)
    const childDepth = inline ? props.depth : props.depth + 1
    let status: Row['status']
    if (node.expanded && !node.loading) {
      if (node.error) status = 'error'
      else if (node.more) status = 'more'
      else if (!inline && node.children?.length === 0) status = 'empty'
    }
    return { node, inline, childDepth, status }
  }),
)
</script>

<template>
  <template v-for="{ node, inline, childDepth, status } in entries" :key="nodeId(node)">
    <slot v-if="!inline" :node :depth />
    <Fold
      v-if="node.expanded || node.children || node.error"
      :open="!!node.expanded && !!(node.children?.length || status)"
    >
      <TreeNodes
        v-if="node.children?.length"
        :profile
        :nodes="node.children"
        :depth="childDepth"
        v-slot="row"
      >
        <slot v-bind="row" />
      </TreeNodes>
      <slot v-if="status" :node :depth="childDepth" :status />
    </Fold>
  </template>
</template>
