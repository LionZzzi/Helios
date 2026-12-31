<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowDown,
  TableProperties,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ListTree,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  Search,
  Timer,
  Waypoints,
  X,
} from '@lucide/vue'
import type { Grid } from '../types'
import { actual, cumulativeTime, estimate, parseExecutionPlan, type PlanNode } from '../executionPlan'
import PlanIcon from './PlanIcon.vue'
import PlanFlow from './PlanFlow.vue'
import PlanInspector from './PlanInspector.vue'

const props = defineProps<{ grid: Grid; analyzed: boolean; requestMs: number }>()
const expanded = defineModel<boolean>('expanded')
const nodes = computed(() => parseExecutionPlan(props.grid))
const root = computed(() => nodes.value[0])
const shared = computed(() => root.value?.buffers?.find((b) => b.pool === '共享'))
const timed = computed(() => nodes.value.some((n) => n.actualTotalTime != null))
const tree = ref<HTMLElement>()
const flow = ref(false)
const closed = ref(new Set<number>())
const selected = ref<number>()
const current = computed(() => nodes.value[selected.value ?? -1])
const panel = ref<boolean>()
const search = ref('')
const hasExamined = computed(() => nodes.value.some((n) => n.examined != null))
const depth = computed(() => nodes.value.reduce((max, n) => Math.max(max, n.depth), 0))
const barValue = (n: PlanNode) => (timed.value ? cumulativeTime(n) : n.cost)
const maxBar = computed(() => nodes.value.reduce((max, n) => Math.max(max, barValue(n) ?? 0), 0))
const accessTitle = computed(() =>
  timed.value
    ? '累计耗时 (ms)'
    : props.analyzed
      ? '实际行数 / 次'
      : hasExamined.value
        ? '预估每次扫描行数'
        : '预估输出行数',
)
const accesses = computed(() => {
  const metric = hasExamined.value ? 'examined' : props.analyzed ? 'actualRows' : 'rows'
  return nodes.value
    .filter((n) => n.target && (n.kind === 'scan' || n.kind === 'index'))
    .map((n) => ({ n, value: timed.value ? cumulativeTime(n) : n[metric] }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1))
})
const groups = computed(() =>
  [
    { label: '全表扫描', items: nodes.value.filter((n) => n.kind === 'scan') },
    { label: '连接', items: nodes.value.filter((n) => n.kind === 'join') },
    { label: '排序', items: nodes.value.filter((n) => n.kind === 'sort' || n.filesort) },
    { label: '临时表', items: nodes.value.filter((n) => n.temporary) },
  ].filter((group) => group.items.length),
)

// Draw the branch line through a subtree only if its parent has another input.
const visible = computed(() => {
  const hidden = new Set<number>()
  const guides: boolean[] = []
  const rows = []
  for (const n of nodes.value) {
    const p = n.parent
    if (p != null && (closed.value.has(p) || hidden.has(p))) {
      hidden.add(n.id)
      continue
    }
    guides.length = n.depth
    if (p != null) guides[n.depth - 1] = nodes.value[p].children.at(-1) !== n.id
    rows.push({ n, lines: guides.slice() })
  }
  return rows
})
function toggle(n: PlanNode) {
  if (!closed.value.delete(n.id)) {
    closed.value.add(n.id)
    if (current.value && !visible.value.some((row) => row.n === current.value)) select(n)
  }
}
function toggleAll() {
  if (closed.value.size) closed.value.clear()
  else {
    closed.value = new Set(nodes.value.filter((n) => n.children.length).map((n) => n.id))
    overview()
  }
}
function overview(open?: boolean) {
  selected.value = undefined
  panel.value = open
}
function select(n: PlanNode) {
  selected.value = n.id
  panel.value = true
}
async function reveal(n: PlanNode) {
  for (let p = n.parent; p != null; p = nodes.value[p].parent) closed.value.delete(p)
  select(n)
  await nextTick()
  tree.value
    ?.querySelector('[aria-pressed="true"] .node-label b')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
function cycle(items: PlanNode[], backwards = false) {
  if (!items.length) return
  const i = items.findIndex((n) => n.id === selected.value)
  const next = backwards ? (i < 1 ? items.length - 1 : i - 1) : (i + 1) % items.length
  reveal(items[next])
}
const matches = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return []
  return nodes.value.filter((n) =>
    [n.title, n.target, n.index, n.operator, ...n.details.map(([, v]) => v)].some((value) =>
      value?.toLowerCase().includes(q),
    ),
  )
})
const highlights = computed(() => new Set(matches.value))
watch(flow, () => {
  if (!flow.value && current.value) reveal(current.value)
})
watch(nodes, () => {
  closed.value.clear()
  search.value = ''
  overview()
})
</script>

<template>
  <div class="plan">
    <div v-if="!nodes.length" class="center sub">
      {{
        grid.truncated
          ? '执行计划已截断'
          : grid.rows.length
            ? '无法识别执行计划格式，可切换至「结果 1」查看原文'
            : '数据库未返回执行计划'
      }}
    </div>
    <template v-else>
      <div class="plan-tools bar">
        <div class="views">
          <button :aria-pressed="!flow" title="计划树" @click="flow = false">
            <ListTree />
            计划树
          </button>
          <button :aria-pressed="flow" title="流程图" @click="flow = true">
            <Waypoints />
            流程图
          </button>
        </div>
        <span class="count sub">{{ nodes.length }} 个节点</span>
        <div class="groups">
          <button
            v-for="{ label, items } in groups"
            :key="label"
            :title="'逐个定位' + label"
            @click="cycle(items)"
          >
            <TableProperties v-if="label === '临时表'" />
            <PlanIcon v-else :kind="items[0].kind" />
            {{ label }}
            <b>{{ items.length }}</b>
          </button>
        </div>
        <span class="grow" />
        <div class="search">
          <Search />
          <input
            v-model="search"
            placeholder="搜索表、索引、条件"
            aria-label="搜索计划节点"
            @keydown.enter.prevent="cycle(matches, $event.shiftKey)"
            @keydown.esc.stop="search = ''"
          />
          <template v-if="search">
            <small>{{ matches.length }}</small>
            <button
              class="icon"
              title="下一个匹配节点 (Enter)"
              :disabled="!matches.length"
              @click="cycle(matches)"
            >
              <ArrowDown />
            </button>
            <button class="icon" title="清空搜索" @click="search = ''"><X /></button>
          </template>
        </div>
        <button
          v-if="!flow"
          class="icon"
          :title="closed.size ? '展开全部' : '折叠全部'"
          :disabled="!nodes.some((n) => n.children.length)"
          @click="toggleAll"
        >
          <ChevronsUpDown v-if="closed.size" />
          <ChevronsDownUp v-else />
        </button>
        <button v-if="accesses.length" class="icon" title="表访问概览" @click="overview(true)">
          <PanelRightOpen />
        </button>
        <button
          class="icon"
          :title="expanded ? '还原编辑器' : '最大化执行计划'"
          @click="expanded = !expanded"
        >
          <Minimize2 v-if="expanded" />
          <Maximize2 v-else />
        </button>
      </div>
      <div v-if="analyzed" class="bar measured" role="region" aria-label="实测摘要">
        <Timer class="green" />
        <span v-if="root.summary?.executionTime != null">
          实际执行耗时
          <strong>{{ actual(root.summary.executionTime) }} ms</strong>
        </span>
        <span
          v-else-if="!root.summary && root.actualTotalTime != null"
          title="MySQL 返回根节点的计时，不含客户端往返"
        >
          根节点耗时
          <strong>{{ actual(root.actualTotalTime) }} ms</strong>
        </span>
        <span v-if="root.summary?.planningTime != null">
          规划
          <b>{{ actual(root.summary.planningTime) }} ms</b>
        </span>
        <span v-if="!timed">无节点计时</span>
        <button v-if="root.buffers" title="查看根节点的缓冲区统计" @click="reveal(root)">
          BUFFERS
          <span v-if="shared" class="buffer-counts">
            共享命中
            <b>{{ actual(shared.hit) }}</b>
            读取
            <b>{{ actual(shared.read) }}</b>
            块
          </span>
          <ChevronRight class="chev" />
        </button>
        <span class="grow" />
        <span class="client-time" title="从发出请求到接收计划，含连接、网络与结果传输">
          客户端往返 {{ requestMs }} ms
        </span>
      </div>
      <div class="body">
        <PlanFlow v-if="flow" :nodes :current :analyzed @select="select" />
        <div
          v-else
          ref="tree"
          class="plan-tree"
          :class="{ examined: hasExamined, analyzed }"
          role="region"
          aria-label="执行计划树"
        >
          <div class="table" :style="{ '--levels': depth }">
            <div class="head metrics">
              <span>操作与对象</span>
              <span v-if="hasExamined" title="预估每次扫描检查的行数">每次扫描</span>
              <span class="predicted" title="预估输出行数，MySQL 查询块中为连接后的行数">预估输出</span>
              <template v-if="analyzed">
                <span title="每次循环平均输出的行数">实际行/次</span>
                <span class="loops">循环</span>
              </template>
              <span v-if="timed" title="平均耗时乘以循环次数，包含输入节点。各节点耗时不能相加">
                累计耗时 ms
              </span>
              <span v-else title="数据库估算值，可能包含下级节点或此前的连接成本，不能相加或视为实际耗时">
                预估成本
              </span>
            </div>
            <div class="step" v-for="{ n, lines } in visible" :key="n.id" :style="{ '--depth': n.depth }">
              <div class="lines" :class="{ leaf: !n.children.length }" aria-hidden="true">
                <i v-for="(through, i) in lines" :key="i" :class="{ through }" />
              </div>
              <button
                v-if="n.children.length"
                class="icon fold-step"
                :title="(closed.has(n.id) ? '展开' : '折叠') + n.title + (n.target || '')"
                :aria-expanded="!closed.has(n.id)"
                @click="toggle(n)"
              >
                <ChevronRight class="chev" :class="{ rotated: !closed.has(n.id) }" />
              </button>
              <button
                class="metrics entry"
                :aria-pressed="selected === n.id"
                :class="{ match: highlights.has(n) }"
                @click="select(n)"
              >
                <span
                  class="node-label"
                  :title="[n.title, n.operator, n.target, n.index, n.hint].filter(Boolean).join(' · ')"
                >
                  <PlanIcon :kind="n.kind" />
                  <b>{{ n.title }}</b>
                  <code v-if="n.target" class="name">{{ n.target }}</code>
                  <small v-if="n.filesort" class="flag">文件排序</small>
                  <small v-if="n.temporary" class="flag">临时表</small>
                  <small v-if="n.index" class="name">{{ n.index }}</small>
                  <small v-else-if="n.hint" class="name">{{ n.hint }}</small>
                  <small v-if="n.operator !== n.title" class="name">{{ n.operator }}</small>
                </span>
                <span v-if="hasExamined">{{ estimate(n.examined) }}</span>
                <span class="predicted">{{ estimate(n.rows) }}</span>
                <template v-if="analyzed">
                  <span>{{ n.actualLoops === 0 ? '未执行' : actual(n.actualRows) }}</span>
                  <span class="loops">{{ actual(n.actualLoops) }}</span>
                </template>
                <span
                  class="cost"
                  :title="timed ? '每次耗时 ' + actual(n.actualTotalTime) + ' ms' : n.costLabel"
                >
                  <i v-if="maxBar && barValue(n)" :style="{ width: (barValue(n)! / maxBar) * 100 + '%' }" />
                  {{ timed ? actual(cumulativeTime(n)) : estimate(n.cost) }}
                </span>
              </button>
            </div>
          </div>
        </div>
        <PlanInspector
          v-if="panel !== false && (current || accesses.length)"
          :class="{ automatic: panel == null }"
          :nodes
          :current
          :accesses
          :access-title="accessTitle"
          @reveal="reveal"
          @overview="overview(true)"
          @close="overview(false)"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.plan,
.body,
.views,
.groups,
.lines,
.node-label {
  display: flex;
  min-width: 0;
}
.plan,
.body,
.plan-tree {
  flex: 1;
  min-height: 0;
}
.plan {
  flex-direction: column;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.plan-tools {
  height: 37px;
  padding-inline: 8px;
  gap: 3px;
  font-size: 11.5px;
}
.plan-tools button {
  gap: 4px;
  height: 24px;
  color: var(--sub);
}
.plan-tools svg {
  width: 14px;
  height: 14px;
}
.views {
  flex: none;
  background: var(--strip);
  padding: 2px;
  border-radius: 6px;
}
.views button {
  height: 22px;
}
.views button[aria-pressed='true'] {
  background: var(--surface);
  color: var(--fg);
  font-weight: 600;
  box-shadow: 0 1px 3px #0002;
}
.count {
  margin: 0 7px;
}
.groups {
  overflow: auto;
  scrollbar-width: none;
}
.groups b {
  color: var(--fg);
}
.plan-tools .search {
  margin: 0 4px;
  height: 24px;
  width: clamp(140px, 18cqi, 200px);
  padding: 0 4px 0 6px;
  gap: 4px;
}
.search button.icon {
  height: 20px;
  width: 18px;
}
.plan-tools input {
  font-size: 11px;
}
.measured {
  height: 31px;
  gap: 14px;
  overflow: auto;
  scrollbar-width: none;
  color: var(--sub);
  font-size: 11.5px;
}
.measured > svg {
  width: 14px;
  margin-right: -8px;
}
.measured b {
  color: var(--fg);
}
.measured strong {
  color: color-mix(in srgb, var(--green) 78%, var(--fg));
  font-size: 12.5px;
}
.measured button {
  gap: 5px;
}
.body {
  position: relative;
  overflow: clip;
}
.plan-tree {
  overflow: auto;
  min-width: 0;
  container-type: inline-size;
  scroll-padding-top: 28px;
}
.table {
  --indent: 16px;
  --columns: 84px 100px;
  --extra: 0px;
  min-width: calc(403px + var(--extra) + var(--levels) * var(--indent));
}
.examined .table {
  --columns: 76px 84px 100px;
  --extra: 76px;
}
.analyzed .table {
  --indent: 13px;
  --columns: 76px 82px 64px 99px;
  --extra: 137px;
}
.metrics {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--columns);
  align-items: center;
  text-align: right;
  gap: 0;
  padding: 0 10px 0 0;
}
.metrics > span:first-child {
  text-align: left;
}
.head {
  height: 28px;
  padding: 0 10px 0 14px;
  background: var(--chrome);
  color: var(--sub);
  font-size: 11.5px;
  font-weight: 500;
  position: sticky;
  top: 0;
  z-index: 2;
  border-bottom: 1px solid var(--line);
}
.head span {
  padding-right: 4px;
}
.step {
  position: relative;
  --left: calc(5px + var(--depth) * var(--indent));
}
.entry {
  width: 100%;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 72%, transparent);
  border-radius: 0;
  height: 29px;
  font-size: 12px;
}
.entry.match {
  background: color-mix(in srgb, var(--amber) 10%, transparent);
}
.entry[aria-pressed='true'] {
  background: var(--select);
  box-shadow: inset 3px 0 var(--blue);
}
.lines {
  position: absolute;
  inset: 0 auto 0 16px;
  pointer-events: none;
}
.lines i {
  width: var(--indent);
  position: relative;
}
.lines i.through {
  box-shadow: inset 1px 0 var(--strong);
}
.lines i:last-child::before {
  content: '';
  position: absolute;
  inset: 0 7px 50% 0;
  border: solid var(--strong);
  border-width: 0 0 1px 1px;
}
.lines.leaf i:last-child::before {
  right: -8px;
}
.fold-step {
  position: absolute;
  z-index: 1;
  left: var(--left);
  top: 3px;
  width: 22px;
  height: 22px;
}
.node-label {
  align-items: center;
  gap: 7px;
  padding-left: calc(var(--left) + 24px);
  overflow: hidden;
}
.node-label code {
  font: 12px var(--mono);
  flex-shrink: 0;
  max-width: 55%;
}
.node-label b {
  scroll-margin: 7px 120px 7px 50px;
}
.flag {
  color: color-mix(in srgb, var(--amber) 75%, var(--fg));
  background: color-mix(in srgb, var(--amber) 11%, transparent);
  padding: 1px 5px;
  border-radius: 4px;
}
.entry > span:not(:first-child) {
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 3px 4px;
}
.cost {
  margin-left: 10px;
  position: relative;
  font-size: 11.5px;
}
.cost i {
  position: absolute;
  inset: 0 auto 0 0;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  border-radius: 3px;
}
@container (max-width:830px) {
  .plan-tools .count,
  .groups svg {
    display: none;
  }
}
@container (max-width:690px) {
  .measured {
    gap: 8px;
  }
  .measured > svg {
    margin-right: -2px;
  }
  .client-time {
    display: none;
  }
  .groups {
    display: none;
  }
  .table {
    --indent: 12px;
  }
  .analyzed .table {
    --indent: 11px;
    --columns: 65px 74px 56px 87px;
    min-width: calc(412px + var(--levels) * var(--indent));
  }
  .analyzed .metrics,
  .analyzed .cost {
    font-size: 11px;
  }
  .analyzed .cost {
    margin-left: 2px;
  }
}
@container (max-width:540px) {
  .buffer-counts,
  .analyzed .predicted,
  .analyzed .loops {
    display: none;
  }
  .analyzed .table {
    --columns: 72px 86px;
    --indent: 10px;
    min-width: calc(250px + var(--levels) * var(--indent));
  }
}
@container (max-width:480px) {
  .views svg {
    display: none;
  }
  .plan-tools {
    padding-inline: 4px;
    gap: 1px;
  }
  .plan-tools .search {
    flex: 1;
    min-width: 72px;
  }
  .plan-tools .search > svg {
    display: none;
  }
}
</style>
