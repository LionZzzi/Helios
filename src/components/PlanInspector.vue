<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, ArrowUpRight, X } from '@lucide/vue'
import { actual, cumulativeTime, estimate, type PlanNode } from '../executionPlan'
import PlanIcon from './PlanIcon.vue'

const props = defineProps<{
  nodes: PlanNode[]
  current?: PlanNode
  accesses: { n: PlanNode; value?: number }[]
  accessTitle: string
}>()
defineEmits<{ reveal: [node: PlanNode]; overview: []; close: [] }>()
const max = computed(() => props.accesses[0]?.value)
const usage = computed(() =>
  [
    { label: '执行', rows: props.current?.buffers },
    { label: '规划', rows: props.current?.summary?.planningBuffers },
  ].filter((section) => section.rows),
)
const inputs = computed(() => props.current?.children.map((id) => props.nodes[id]) ?? [])
const parent = computed(() =>
  props.current?.parent != null ? props.nodes[props.current.parent] : undefined,
)
</script>

<template>
  <section class="inspector" :aria-label="current ? '节点详情' : '表访问概览'">
    <header class="line">
      <button
        v-if="current && accesses.length"
        class="icon"
        title="返回表访问概览"
        @click="$emit('overview')"
      >
        <ArrowLeft />
      </button>
      <strong>{{ current ? '节点详情' : '表访问 · ' + accesses.length }}</strong>
      <span class="grow" />
      <small v-if="!current">{{ accessTitle }}</small>
      <button class="icon" title="关闭计划侧栏" @click="$emit('close')"><X /></button>
    </header>
    <div v-if="current" class="details" :key="current.id">
      <div class="line">
        <PlanIcon :kind="current.kind" />
        <strong>{{ current.title }}</strong>
        <small v-if="current.title !== current.operator">{{ current.operator }}</small>
      </div>
      <code v-if="current.target">{{ current.target }}</code>
      <div class="metrics runtime" v-if="current.actualLoops != null">
        <span>
          <small>实际行数/次</small>
          {{ current.actualLoops ? actual(current.actualRows) : '未执行' }}
        </span>
        <span>
          <small>循环次数</small>
          {{ actual(current.actualLoops) }}
        </span>
        <span v-if="cumulativeTime(current) != null">
          <small>累计耗时</small>
          {{ actual(cumulativeTime(current)) }} ms
        </span>
      </div>
      <div class="metrics" v-if="current.examined != null || current.rows != null || current.cost != null">
        <span v-if="current.examined != null">
          <small>每次扫描</small>
          {{ estimate(current.examined) }}
        </span>
        <span v-if="current.rows != null">
          <small>预估输出</small>
          {{ estimate(current.rows) }}
        </span>
        <span v-if="current.cost != null">
          <small>{{ current.costLabel || '预估成本' }}</small>
          {{ estimate(current.cost) }}
        </span>
      </div>
      <div v-if="current.actualLoops && current.actualTotalTime != null" class="metrics">
        <span v-if="current.actualStartupTime != null">
          <small>首行耗时/次</small>
          {{ actual(current.actualStartupTime) }} ms
        </span>
        <span>
          <small>平均耗时/次</small>
          {{ actual(current.actualTotalTime) }} ms
        </span>
      </div>
      <table v-for="{ label, rows } in usage" :key="label" class="buffers">
        <caption>{{ label }} BUFFERS · 块</caption>
        <thead>
          <tr>
            <th>类型</th>
            <th>命中</th>
            <th>读取</th>
            <th>脏块</th>
            <th>写入</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.pool">
            <th>{{ row.pool }}</th>
            <td>{{ actual(row.hit) }}</td>
            <td>{{ actual(row.read) }}</td>
            <td>{{ actual(row.dirtied) }}</td>
            <td>{{ actual(row.written) }}</td>
          </tr>
        </tbody>
      </table>
      <dl>
        <template v-if="current.index">
          <dt>使用索引</dt>
          <dd>{{ current.index }}</dd>
        </template>
        <template v-if="current.temporary || current.filesort">
          <dt>执行方式</dt>
          <dd>
            {{ [current.temporary && '临时表', current.filesort && '文件排序'].filter(Boolean).join('、') }}
          </dd>
        </template>
        <template v-for="[key, v] in current.details" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ v }}</dd>
        </template>
      </dl>
      <template v-if="inputs.length">
        <small>输入节点</small>
        <button v-for="n in inputs" :key="n.id" @click="$emit('reveal', n)">
          <PlanIcon :kind="n.kind" />
          {{ n.title }}
          <code class="name">{{ n.target }}</code>
        </button>
      </template>
      <button v-if="parent" class="sub" @click="$emit('reveal', parent)">
        <ArrowUpRight />
        输出到 {{ parent.title }}
        <code class="name">{{ parent.target }}</code>
      </button>
    </div>
    <div v-else class="accesses">
      <button
        v-for="{ n, value } in accesses"
        :key="n.id"
        :title="'定位 ' + n.target + ' · ' + n.title"
        @click="$emit('reveal', n)"
      >
        <PlanIcon :kind="n.kind" />
        <code class="name">{{ n.target }}</code>
        <small>{{ n.title }}</small>
        <strong>{{ n.actualLoops === 0 ? '未执行' : actual(value) }}</strong>
        <span v-if="max">
          <i :class="{ scan: n.kind === 'scan' }" :style="{ width: ((value ?? 0) / max) * 100 + '%' }" />
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.inspector {
  background: var(--surface);
  border-left: 1px solid var(--line);
  flex: 0 0 clamp(270px, 29%, 360px);
  display: flex;
  min-width: 0;
  flex-direction: column;
}
header {
  padding: 0 6px 0 12px;
  background: var(--chrome);
  border-bottom: 1px solid var(--line);
  height: 28px;
  flex: none;
}
header .icon {
  width: 22px;
  height: 22px;
  color: var(--sub);
}
header svg,
.details button svg {
  width: 14px;
  height: 14px;
}
.accesses,
.details {
  overflow: auto;
}
.accesses {
  padding: 4px 5px;
}
button {
  width: 100%;
  justify-content: flex-start;
}
.accesses button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  gap: 7px;
  padding: 9px;
  text-align: left;
}
code,
dd {
  font-family: var(--mono);
}
.accesses span {
  grid-column: 1/-1;
  height: 4px;
  border-radius: 2px;
  background: var(--strip);
}
.accesses i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--green);
}
.accesses i.scan {
  background: var(--amber);
}
.accesses strong {
  text-align: right;
  min-width: 40px;
}
.details {
  user-select: text;
  -webkit-user-select: text;
  padding: 12px;
  overflow-wrap: anywhere;
}
.details > .line {
  flex-wrap: wrap;
  margin-bottom: 5px;
}
.metrics {
  display: flex;
  gap: 6px;
  margin-top: 8px;
}
.runtime {
  color: color-mix(in srgb, var(--green) 75%, var(--fg));
}
.runtime span:last-child {
  flex-grow: 1.25;
}
.buffers {
  width: 100%;
  font-size: 11px;
  text-align: right;
  margin: 10px 0;
  border-collapse: collapse;
}
.buffers caption {
  text-align: left;
  font-weight: 550;
  margin-bottom: 3px;
}
.buffers :is(td, th) {
  border-bottom: 1px solid var(--line);
  padding: 3px 2px;
}
.buffers th {
  white-space: nowrap;
  font-weight: 400;
  color: var(--sub);
}
.buffers th:first-child {
  text-align: left;
}
.metrics span {
  flex: 1;
  font-weight: 550;
}
.metrics small {
  display: block;
  font-weight: 400;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 7px 9px;
  font-size: 11.5px;
}
dt {
  color: var(--sub);
  max-width: 78px;
}
dd {
  margin: 0;
  white-space: pre-wrap;
}
@container (max-width:810px) {
  .automatic {
    display: none;
  }
  .inspector {
    position: absolute;
    inset: 0 0 0 auto;
    width: min(300px, 90%);
    z-index: 3;
    box-shadow: var(--shadow);
  }
}
</style>
