<script setup lang="ts">
import { computed, useId, watch } from 'vue'
import { Minus, Plus, Scan } from '@lucide/vue'
import { actual, cumulativeTime, estimate, type PlanNode } from '../executionPlan'
import { layoutGraph, nodeHeight, flowSize } from '../lineage/layout'
import { useViewport } from '../lineage/viewport'
import PlanIcon from './PlanIcon.vue'

const props = defineProps<{ nodes: PlanNode[]; current?: PlanNode; analyzed: boolean }>()
defineEmits<{ select: [node: PlanNode] }>()
const marker = useId()
const graph = computed(() =>
  layoutGraph(
    props.nodes.map((n) => ({ id: String(n.id), kind: 'result', name: n.title, fields: [] })),
    props.nodes.flatMap((n) => n.children.map((id) => ({ from: String(id), to: String(n.id) }))),
    undefined,
    undefined,
    flowSize,
  ),
)
const cards = computed(() =>
  graph.value.nodes.map(({ node, x, y }) => ({ n: props.nodes[Number(node.id)], x, y })),
)
const { view, size, frame, fitScale, scaleAt, wheel, startPan, pan, key, keepVisible } = useViewport(
  36,
  fit,
  zoom,
  reset,
)
function zoom(scale: number, x?: number, y?: number) {
  scaleAt(Math.min(2.5, Math.max(scale, Math.min(0.3, fitScale(graph.value)))), x, y)
}
function fit() {
  frame(graph.value)
}
function reveal(id?: number) {
  const card = cards.value.find((c) => c.n.id === id)
  if (!card) return
  keepVisible(card.x, card.y, flowSize.width, nodeHeight)
  const right = size.width - graph.value.width * view.scale
  if (right < 0) view.x = Math.max(right - 10, Math.min(10, view.x))
}
function reset() {
  frame(graph.value, Math.max(0.9, fitScale(graph.value)))
  reveal(props.current?.id ?? cards.value[0]?.n.id)
}
watch(graph, reset)
watch(
  () => props.current,
  (n) => reveal(n?.id),
)
</script>

<template>
  <div class="flow">
    <div
      ref="canvas"
      class="canvas"
      tabindex="0"
      role="region"
      aria-label="执行计划流程图"
      @pointerdown="startPan"
      @pointermove="pan"
      @wheel.prevent="wheel"
      @keydown="key"
    >
      <div
        class="scene"
        :style="{
          width: graph.width + 'px',
          height: graph.height + 'px',
          transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')',
        }"
      >
        <svg aria-hidden="true">
          <defs>
            <marker :id="marker" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0 0 6 3 0 6Z" fill="var(--muted)" />
            </marker>
          </defs>
          <path
            v-for="{ edge, d } in graph.paths"
            :key="edge.from"
            :d
            :marker-end="'url(#' + marker + ')'"
            fill="none"
            stroke-width="1.6"
            :stroke="
              current?.id === Number(edge.to) || current?.id === Number(edge.from)
                ? 'var(--blue)'
                : 'var(--muted)'
            "
          />
        </svg>
        <button
          v-for="{ n, x, y } in cards"
          :key="n.id"
          :aria-pressed="n === current"
          :style="{
            left: x + 'px',
            top: y + 'px',
            height: nodeHeight + 'px',
            width: flowSize.width + 'px',
          }"
          :title="[n.title, n.target, n.operator, n.index, n.hint].filter(Boolean).join(' · ')"
          @focus="reveal(n.id)"
          @click="$emit('select', n)"
        >
          <strong class="line">
            <PlanIcon :kind="n.kind" />
            {{ n.title }}
          </strong>
          <code class="name">{{ n.target || n.hint || n.operator }}</code>
          <small v-if="analyzed && n.actualLoops != null" class="estimates">
            <span v-if="!n.actualLoops">未执行</span>
            <template v-else>
              <span>{{ actual(n.actualRows) }} 行 × {{ actual(n.actualLoops) }} 次</span>
              <span v-if="n.actualTotalTime != null">{{ actual(cumulativeTime(n)) }} ms</span>
            </template>
          </small>
          <small v-else class="estimates">
            <span v-if="n.examined != null">扫描 {{ estimate(n.examined) }} 行</span>
            <span v-if="n.rows != null">输出 {{ estimate(n.rows) }} 行</span>
            <span v-if="n.examined == null && n.cost != null">成本 {{ estimate(n.cost) }}</span>
            <span v-if="n.filesort">文件排序</span>
            <span v-if="n.temporary">临时表</span>
          </small>
        </button>
      </div>
    </div>
    <div class="line tools">
      <small>输入 → 输出 · {{ analyzed ? '实测行数 × 循环次数' : '预估值' }}</small>
      <span class="grow" />
      <button class="icon" title="缩小流程图" @click="zoom(view.scale / 1.2)"><Minus /></button>
      <button title="原始大小" @click="zoom(1)">{{ Math.round(view.scale * 100) }}%</button>
      <button class="icon" title="放大流程图" @click="zoom(view.scale * 1.2)"><Plus /></button>
      <button class="icon" title="适应画布" @click="fit"><Scan /></button>
    </div>
  </div>
</template>

<style scoped>
.flow {
  flex: 1;
  min-width: 0;
  position: relative;
}
.canvas {
  position: absolute;
  inset: 0;
  overflow: clip;
  background: var(--stripe);
  cursor: grab;
  touch-action: none;
}
.canvas:active {
  cursor: grabbing;
}
.canvas:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: -2px;
}
.scene {
  position: absolute;
  transform-origin: 0 0;
}
.scene > svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}
.scene button {
  position: absolute;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 6px 9px;
  overflow: hidden;
  background: var(--raised);
  border: 1px solid var(--strong);
  border-radius: 8px;
  box-shadow: 0 2px 4px #00000008;
}
.scene button[aria-pressed='true'] {
  border-color: var(--blue);
  box-shadow: 0 0 0 3px var(--select);
}
.name {
  max-width: 100%;
}
code {
  font: 11px/1.3 var(--mono);
}
.estimates {
  display: flex;
  flex-wrap: wrap;
  column-gap: 9px;
  line-height: 1.2;
  max-width: 100%;
}
.tools {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 3px 9px;
  background: var(--surface);
  color: var(--sub);
  border-top: 1px solid var(--line);
}
.tools svg {
  width: 14px;
  height: 14px;
}
</style>
