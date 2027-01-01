<script setup lang="ts">
import { computed, ref } from 'vue'
import { Download } from '@lucide/vue'
import { coverage } from '../lineage/evidence'
import { impactCsv } from '../lineage/impact'
import type { DiagramEdge, DiagramNode, StatementInfo } from '../lineage/model'
import type { FieldGraph } from '../lineage/fields'
import { saveText, message } from '../api'
import { notify } from '../work'
const props = defineProps<{
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  graph: FieldGraph
  reports: string[]
  scope: string
  statements?: StatementInfo[]
}>()
const type = ref(''),
  search = ref(''),
  limit = ref(30)
const report = computed(() =>
  coverage(props.nodes, props.edges, props.graph, props.reports, props.statements),
)
const filtered = computed(() =>
  report.value.rows.filter(
    (r) =>
      (!type.value || r.type === type.value) &&
      [r.name, r.via, r.reason, r.origin]
        .join(' ')
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
  ),
)
async function download() {
  try {
    if (
      await saveText(
        'Helios-evidence.csv',
        impactCsv(report.value.rows, '完整范围', 'down', props.scope + ' · ' + report.value.summary),
      )
    )
      notify('已导出依据与覆盖情况')
  } catch (e) {
    notify(message(e), true)
  }
}
</script>
<template>
  <section aria-label="依据与覆盖">
    <div class="line">
      <strong class="grow">依据与覆盖</strong>
      <button class="link" @click="download">
        <Download />
        导出依据
      </button>
    </div>
    <p>{{ report.summary }}</p>
    <small>仅统计本次输入和可见对象。目录核对只验证对象和字段，不代表实际运行。</small>
    <div class="line filters">
      <select v-model="type" aria-label="依据类型">
        <option value="">全部</option>
        <option v-for="t of ['对象', '取值', '条件', '待核实', '提示']" :key="t">{{ t }}</option>
      </select>
      <input
        class="grow"
        type="search"
        v-model="search"
        placeholder="搜索字段、来源或原因"
        aria-label="搜索血缘依据"
      />
    </div>
    <div class="evidence-list">
      <div class="entry" v-for="r of filtered.slice(0, limit)" :key="r.id">
        <div v-if="r.via" class="route">
          {{ r.via }}
          <template v-if="r.name">→ {{ r.name }}</template>
        </div>
        <small :class="{ amber: r.type === '待核实' || r.type === '提示' }">
          {{ r.reason }} · {{ r.origin }}
        </small>
      </div>
      <button class="link" v-if="limit < filtered.length" @click="limit += 50">显示更多</button>
      <small v-if="!filtered.length">当前范围没有匹配项</small>
    </div>
  </section>
</template>
<style scoped>
section {
  padding: 12px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  overflow-wrap: anywhere;
}
p {
  margin: 8px 0 4px;
  line-height: 1.7;
}
small {
  color: var(--sub);
  font-size: 11px;
  line-height: 1.6;
}
.amber {
  color: var(--amber);
}
.filters {
  margin-block: 10px;
  gap: 6px;
}
select,
input {
  font-size: 12px;
  min-width: 0;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 6px;
}
.evidence-list {
  max-height: 30vh;
  overflow: auto;
  user-select: text;
}
.route {
  font: 12px/1.6 var(--mono);
}
.entry {
  border-top: 1px solid var(--line);
  padding: 7px 0;
}
button {
  font-size: 12px;
}
</style>
