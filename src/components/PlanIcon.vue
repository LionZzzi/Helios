<script setup lang="ts">
import { Table2, KeyRound, Merge, ArrowDownWideNarrow, Sigma, Filter, Layers, Box } from '@lucide/vue'
import type { PlanNode } from '../executionPlan'

defineProps<{ kind: PlanNode['kind'] }>()
const icons = {
  scan: Table2,
  index: KeyRound,
  join: Merge,
  sort: ArrowDownWideNarrow,
  group: Sigma,
  filter: Filter,
  query: Layers,
  other: Box,
}
</script>

<template>
  <component :is="icons[kind]" :class="'plan-' + kind" aria-hidden="true" />
</template>

<style scoped>
svg {
  width: 14px;
  height: 14px;
  color: var(--sub);
}
.plan-scan {
  color: var(--amber);
}
.plan-index {
  color: var(--green);
}
.plan-join {
  color: var(--violet);
  transform: rotate(90deg);
}
.plan-group,
.plan-query {
  color: var(--blue);
}
.plan-sort,
.plan-filter {
  color: var(--cyan);
}
</style>
