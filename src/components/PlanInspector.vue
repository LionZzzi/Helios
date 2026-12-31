<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, ArrowUpRight, X } from '@lucide/vue'
import { estimate, type PlanNode } from '../executionPlan'
import PlanIcon from './PlanIcon.vue'

const props = defineProps<{
  nodes: PlanNode[]
  current?: PlanNode
  accesses: PlanNode[]
  hasExamined: boolean
}>()
defineEmits<{ reveal: [node: PlanNode]; overview: []; close: [] }>()
const value = (n: PlanNode) => (props.hasExamined ? n.examined : n.rows)
const max = computed(() => props.accesses.length && value(props.accesses[0]))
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
      <small v-if="!current">{{ hasExamined ? '预估每次扫描行数' : '预估输出行数' }}</small>
      <button class="icon" title="关闭计划侧栏" @click="$emit('close')"><X /></button>
    </header>
    <div v-if="current" class="details" :key="current.id">
      <div class="line">
        <PlanIcon :kind="current.kind" />
        <strong>{{ current.title }}</strong>
        <small v-if="current.title !== current.operator">{{ current.operator }}</small>
      </div>
      <code v-if="current.target">{{ current.target }}</code>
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
        v-for="n in accesses"
        :key="n.id"
        :title="'定位 ' + n.target + ' · ' + n.title"
        @click="$emit('reveal', n)"
      >
        <PlanIcon :kind="n.kind" />
        <code class="name">{{ n.target }}</code>
        <small>{{ n.title }}</small>
        <strong>{{ estimate(value(n)) }}</strong>
        <span v-if="max">
          <i :class="{ scan: n.kind === 'scan' }" :style="{ width: ((value(n) ?? 0) / max) * 100 + '%' }" />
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
  gap: 14px;
  margin-top: 8px;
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
