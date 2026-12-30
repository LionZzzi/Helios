<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight, Waypoints } from '@lucide/vue'
import type { Grid } from '../types'
import Fold from './Fold.vue'
const props = defineProps<{ grid: Grid }>()
type Step = {
  id: number
  parent: number
  title: string
  target: string
  cost: number
  rows?: number
  detail: string
  depth: number
}
const closed = ref(new Set<number>())
watch(
  () => props.grid,
  () => closed.value.clear(),
)
const steps = computed(() => {
  const out: Step[] = []
  function add(
    title: string,
    target: string,
    cost: number,
    rows: number | undefined,
    detail: string,
    parent = -1,
  ) {
    const id = out.length
    out.push({
      id,
      parent,
      title,
      target,
      cost,
      rows,
      detail,
      depth: parent < 0 ? 0 : out[parent].depth + 1,
    })
    return id
  }
  function pg(n: any, parent = -1) {
    const id = add(
      n['Node Type'],
      n['Relation Name'] || n['Alias'] || '',
      +n['Total Cost'] || 0,
      n['Plan Rows'],
      [n['Index Name'], n['Index Cond'], n['Hash Cond'], n['Join Type'], n['Filter'], n['Sort Key']]
        .filter(Boolean)
        .join(' · '),
      parent,
    )
    for (const child of n.Plans ?? []) pg(child, id)
  }
  function mysql(n: any, name: string, parent = -1) {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const child of n) mysql(child, name, parent)
      return
    }
    const info = n.cost_info
    const id = add(
      n.access_type || name.replaceAll('_', ' '),
      n.table_name || '',
      Number(info?.prefix_cost ?? info?.query_cost ?? info?.read_cost ?? 0),
      n.rows_produced_per_join ?? n.rows_examined_per_scan,
      [n.key, n.attached_condition, n.message].filter(Boolean).join(' · '),
      parent,
    )
    for (const [key, v] of Object.entries(n))
      if (key !== 'cost_info' && v && typeof v === 'object') mysql(v, key, id)
  }
  const data = props.grid.rows
  try {
    const plan = JSON.parse(data[0]?.[0] ?? '{}')
    if (plan[0]?.Plan) pg(plan[0].Plan)
    else if (plan.query_block) mysql(plan.query_block, 'Query Block')
  } catch {
    /* Some servers return tabular plans. */
  }
  if (!out.length) {
    const ids = new Map<string, number>()
    for (const row of data) {
      if (row.length === 4) ids.set(row[0]!, add(row[3] ?? 'Scan', '', 0, undefined, '', ids.get(row[1]!)))
      else add(row[1] || '执行步骤', row[2] || '', 0, undefined, row.filter(Boolean).join(' · '))
    }
  }
  return out
})
const max = computed(() => Math.max(1, ...steps.value.map((s) => s.cost)))
const hidden = computed(() => {
  const ids = new Set<number>()
  for (const step of steps.value) {
    if (closed.value.has(step.parent) || ids.has(step.parent)) ids.add(step.id)
  }
  return ids
})
</script>
<template>
  <div class="plan">
    <div class="step header">
      <span class="line">
        <Waypoints />
        执行计划 · {{ steps.length }} 个节点
      </span>
      <span>预估行数</span>
      <span>预估成本</span>
    </div>
    <Fold v-for="s in steps" :key="s.id" :open="!hidden.has(s.id)">
      <div class="step">
        <div class="line" :style="{ paddingLeft: s.depth * 18 + 'px' }">
          <button
            v-if="steps[s.id + 1]?.parent === s.id"
            class="icon"
            title="展开或折叠"
            :aria-expanded="!closed.has(s.id)"
            @click="closed.has(s.id) ? closed.delete(s.id) : closed.add(s.id)"
          >
            <ChevronRight class="chev" :class="{ rotated: !closed.has(s.id) }" />
          </button>
          <i v-else />
          <div>
            <strong :class="/seq scan|^scan|^all$/i.test(s.title) ? 'amber' : 'blue'">{{ s.title }}</strong>
            {{ s.target }}
            <small v-if="s.detail">{{ s.detail }}</small>
          </div>
        </div>
        <span>{{ s.rows?.toLocaleString() ?? '—' }}</span>
        <span class="cost">
          <b :style="{ width: (s.cost / max) * 100 + '%' }" />
          {{ s.cost || '—' }}
        </span>
      </div>
    </Fold>
    <p v-if="!steps.length" class="sub">未返回执行计划，请切换到数据表查看。</p>
  </div>
</template>
<style scoped>
.plan {
  overflow: auto;
  flex: 1;
  min-height: 0;
  font-size: 12px;
  user-select: text;
  -webkit-user-select: text;
}
.step {
  display: grid;
  grid-template-columns: minmax(258px, 1fr) 88px 115px;
  gap: 12px;
  align-items: center;
  padding: 8px 15px;
  border-bottom: 1px solid var(--line);
  min-width: 510px;
}
.step span:not(:first-child) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.step.header {
  background: var(--chrome);
  position: sticky;
  top: 0;
  color: var(--sub);
  font-weight: 550;
  z-index: 1;
}
.step i {
  display: block;
  flex: none;
  width: 7px;
  height: 7px;
  background: var(--green);
  border-radius: 50%;
  margin: 0 9px;
}
.step small {
  display: block;
  font: 11px/1.5 var(--mono);
  color: var(--sub);
  overflow-wrap: anywhere;
}
.cost {
  position: relative;
  padding: 4px;
}
.cost b {
  position: absolute;
  inset: 0 auto 0 0;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  border-radius: 3px;
}
</style>
