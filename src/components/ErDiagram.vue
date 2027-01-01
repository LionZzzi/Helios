<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ChevronDown,
  CircleAlert,
  Database,
  Download,
  FileClock,
  LayoutGrid,
  Link2,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  RefreshCw,
  Save,
  SaveAll,
  Search,
  Unplug,
  Workflow,
  X,
} from '@lucide/vue'
import { message, saveText } from '../api'
import { ask, newQuery, notify, open as reconnect, openTable, w } from '../work'
import { modes } from '../er/layout'
import { qualified, tableId, type Entity, type Relation, type Virtual } from '../er/model'
import { useDiagram } from '../er/useDiagram'
import type { Tab } from '../types'
import { droppedTable, hasTable } from '../er/drag'
import SidePanel from './SidePanel.vue'
import Modal from './Modal.vue'
import ErPicker from './ErPicker.vue'
import ErCanvas from './ErCanvas.vue'
import ErDetails from './ErDetails.vue'
import ErLink from './ErLink.vue'

const { tab } = defineProps<{ tab: Tab }>()
const {
  active,
  profile,
  target,
  load,
  loading,
  error,
  catalog,
  graph,
  local,
  tables,
  schemas,
  schema,
  scope,
  cards,
  links,
  visible,
  mode,
  setMode,
  positions,
  selection,
  table,
  field,
  selected,
  focus,
  depth,
  pick,
  inspect,
  show,
  around,
  toggle,
  annotate,
  add,
  remove,
  save,
  saveAs,
  restore,
  forgetView,
} = useDiagram(tab)
const details = ref(true)
const rightWidth = ref(264)
const canvas = ref<InstanceType<typeof ErCanvas>>()
const picking = ref(false)
const picker = ref<InstanceType<typeof ErPicker>>()
const pickButton = ref<HTMLButtonElement>()
const adding = ref(false)
const dragging = ref(false)
const saveName = ref<string>()
const saveError = ref('')
const qualify = computed(() => profile.value?.kind === 'postgres' && !schema.value)
const root = computed(() => graph.value.tables.get(focus.value))
const virtualCount = computed(() => links.value.filter((r) => r.virtual).length)
const showingDetails = computed(() => !!table.value && details.value && !tab.erFocus && !w.panel)

watch([active, target], () => {
  picking.value = dragging.value = adding.value = false
  saveName.value = undefined
})
watch(catalog, () => (adding.value = false))
watch(focus, () => {
  if (focus.value) details.value = true
})
function outside(e: PointerEvent) {
  const el = e.target as Element
  if (picking.value && !pickButton.value?.contains(el) && !picker.value?.$el.contains(el))
    picking.value = false
}
function shortcut(e: KeyboardEvent) {
  if (!active.value || e.defaultPrevented || document.querySelector('dialog[open]')) return
  if ((e.metaKey || e.ctrlKey) && catalog.value) {
    if (e.key.toLowerCase() === 'f') {
      e.preventDefault()
      picking.value = true
      void nextTick(() => picker.value?.focus())
    } else if (e.key.toLowerCase() === 's' && cards.value.length) {
      e.preventDefault()
      if (e.shiftKey) startCopy()
      else save()
    }
  }
  if (e.key === 'Escape' && !tab.erFocus && !w.panel) {
    if (picking.value) picking.value = false
    else pick()
  }
}
onMounted(() => {
  window.addEventListener('keydown', shortcut, true)
  window.addEventListener('pointerdown', outside, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', shortcut, true)
  window.removeEventListener('pointerdown', outside, true)
})
function startCopy() {
  saveError.value = ''
  saveName.value = ''
}
function copyDiagram() {
  saveError.value = saveAs(saveName.value?.trim() ?? '')
  if (!saveError.value) saveName.value = undefined
}
function dragOver(e: DragEvent) {
  if (!hasTable(e) || !catalog.value) return
  e.preventDefault()
  e.dataTransfer!.dropEffect = 'copy'
  dragging.value = true
}
async function drop(e: DragEvent) {
  dragging.value = false
  if (!hasTable(e) || !active.value || !catalog.value) return
  const source = droppedTable(e, tab.id, tab.db)
  if (!source) return notify('只能拖入当前连接和数据库中的表', true)
  const t = graph.value.tables.get(tableId(source.schema, source.name))
  if (!t) return notify('找不到可读字段，请刷新 ER 图后重试', true)
  if (visible.value.has(t.id)) return locate(t)
  const placement = canvas.value?.dropAt(e, t)
  const ids = new Set(visible.value)
  ids.add(t.id)
  show(ids, schema.value === t.schema ? schema.value : '')
  if (placement) positions.value = placement.positions
  pick(t)
  await nextTick()
  placement?.restore()
}
function select(t?: Entity, column?: string) {
  pick(t, column)
  if (t) {
    details.value = true
    w.panel = ''
  }
}
async function locate(t: Entity, column?: string) {
  if (!visible.value.has(t.id)) toggle(t)
  if (column) setMode('all')
  select(t, column)
  await nextTick()
  canvas.value?.locate(t, column)
}
function relation(r: Relation) {
  inspect(r)
  w.panel = ''
  details.value = true
}
function open(t: Entity, action: 'table' | 'structure' | 'ddl' = 'structure') {
  if (!profile.value) return
  const object = { schema: t.schema, name: t.name }
  if (action === 'ddl') {
    tab.erFocus = false
    w.panel = { profile: profile.value, db: tab.db, table: object }
  } else openTable(tab.id, tab.db, object, action)
}
function query(sql: string) {
  if (!profile.value) return
  newQuery(sql, tab.id, tab.db, table.value?.schema)
}
function addLink(link: Virtual) {
  if (add(link)) {
    adding.value = false
    tab.erFocus = false
    w.panel = ''
    details.value = true
  }
}
async function deleteLink(r: Pick<Relation, 'name' | 'pairs'>) {
  const db = catalog.value
  if (
    await ask(
      '删除虚拟关系？',
      '将从本机 ER 图移除「' + r.name + '」。数据库结构不受影响。',
      '删除',
      undefined,
      true,
    )
  ) {
    if (db === catalog.value) remove(r.pairs)
  }
}
async function download() {
  if (!canvas.value) return
  try {
    if (await saveText((tab.erName ?? tab.db) + '-ER.svg', canvas.value.svg())) notify('已导出 ER 图')
  } catch (e) {
    notify(message(e), true)
  }
}
</script>
<template>
  <section class="er" aria-label="ER 图工作区">
    <div class="bar actions">
      <button
        class="icon"
        title="刷新 ER 图"
        aria-label="刷新 ER 图"
        :disabled="!target || loading"
        @click="load()"
      >
        <RefreshCw :class="{ spin: loading }" />
      </button>
      <template v-if="catalog">
        <button
          ref="pickButton"
          class="choose"
          title="选表和搜索 (⌘F)"
          aria-label="选表和搜索"
          :aria-expanded="picking"
          @click="picking = !picking"
        >
          <Search />
          选表
          <span class="sub">{{ cards.length }}/{{ scope.length }}</span>
          <ChevronDown />
        </button>
        <label v-if="profile?.kind === 'postgres'" class="picker">
          <span class="name">{{ schema || '全部模式' }}</span>
          <ChevronDown />
          <select
            aria-label="ER 模式"
            :value="schema"
            @change="show(null, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">全部模式</option>
            <option v-for="s in schemas" :key="s">{{ s }}</option>
          </select>
        </label>
        <div class="segments" role="group" aria-label="字段显示">
          <button
            v-for="(label, key) of modes"
            :key
            :class="{ on: key === mode }"
            :aria-pressed="mode === key"
            @click="setMode(key)"
          >
            {{ label }}
          </button>
        </div>
        <label class="picker compact-mode">
          <span class="name">{{ modes[mode] }}</span>
          <ChevronDown />
          <select
            aria-label="字段显示"
            :value="mode"
            @change="setMode(($event.target as HTMLSelectElement).value as keyof typeof modes)"
          >
            <option v-for="(label, key) in modes" :key :value="key">{{ label }}</option>
          </select>
        </label>
        <span class="grow" />
        <button title="自动布局" aria-label="自动布局" :disabled="!cards.length" @click="canvas?.arrange()">
          <LayoutGrid />
          <span>自动布局</span>
        </button>
        <button
          title="添加虚拟关系"
          aria-label="添加虚拟关系"
          :disabled="!tables.length"
          @click="adding = true"
        >
          <Link2 />
          <span>虚拟关系</span>
        </button>
        <button
          title="保存当前表范围、显示方式和布局 (⌘S)"
          aria-label="保存视图"
          :disabled="!cards.length"
          @click="save"
        >
          <Save />
          <span>保存视图</span>
        </button>
        <button
          title="另存为 ER 图 (⌘⇧S)"
          aria-label="另存为 ER 图"
          :disabled="!cards.length"
          @click="startCopy"
        >
          <SaveAll />
          <span>另存为</span>
        </button>
        <button title="导出 SVG" aria-label="导出 SVG" :disabled="!cards.length" @click="download">
          <Download />
          <span>导出 SVG</span>
        </button>
        <button
          v-if="table && !details && !tab.erFocus && !w.panel"
          class="icon"
          title="展开详情"
          @click="details = true"
        >
          <PanelRightOpen />
        </button>
      </template>
      <span v-else class="name">{{ tab.db }}</span>
      <button
        class="icon"
        :title="tab.erFocus ? '退出专注模式 (Esc)' : '专注模式'"
        :aria-label="tab.erFocus ? '退出专注模式' : '专注模式'"
        :aria-pressed="!!tab.erFocus"
        @click="tab.erFocus = !tab.erFocus"
      >
        <Minimize2 v-if="tab.erFocus" />
        <Maximize2 v-else />
      </button>
    </div>
    <ErPicker
      v-if="picking && catalog"
      ref="picker"
      :scope
      :qualify
      :notes="local.notes"
      :visible
      :selection
      :field
      @show="show"
      @toggle="toggle"
      @locate="locate"
      @close="picking = false"
    >
      <div v-if="local.view" class="line restore">
        <button @click="restore">
          <FileClock />
          恢复已存视图
        </button>
        <button
          v-if="!tab.erName"
          class="icon sub"
          title="移除已存视图，保留虚拟关系和注释"
          @click="forgetView"
        >
          <X />
        </button>
      </div>
    </ErPicker>
    <div class="stage">
      <div
        class="output"
        :class="{ dragging }"
        @dragover="dragOver"
        @dragleave="dragging = false"
        @drop.prevent="drop"
      >
        <div v-if="error" class="notice failure" role="alert">
          <CircleAlert />
          <span class="grow">{{ error }}</span>
          <button v-if="target" :disabled="loading" @click="load()">重试</button>
        </div>
        <div v-if="graph.omitted" class="notice sub">
          已略过 {{ graph.omitted }} 条跨库或无法核实完整列映射的外键。
        </div>
        <div v-for="(link, i) in graph.invalid" :key="i" class="notice line sub">
          <span class="grow">虚拟关系「{{ link.name }}」涉及的表或字段不可用。</span>
          <button @click="deleteLink(link)">移除</button>
        </div>
        <div v-if="root" class="focus-line line">
          <Workflow />
          <strong class="name">{{ qualified(root) }}</strong>
          <button
            v-for="n in [1, 2]"
            :key="n"
            :aria-pressed="n === depth"
            :class="{ on: n === depth }"
            @click="around(root, n)"
          >
            {{ n }} 层
          </button>
          <button class="icon" title="退出聚焦，显示全部" @click="show(null)"><X /></button>
        </div>
        <ErCanvas
          v-if="cards.length"
          ref="canvas"
          :tables="cards"
          :links
          :mode
          :qualify
          :notes="local.notes"
          :field
          :selection
          :relation="selected"
          v-model:positions="positions"
          @pick="select"
          @inspect="relation"
          @open="open"
        />
        <div class="empty center" v-else>
          <template v-if="loading">
            <LoaderCircle class="spin" />
            正在读取表和外键…
          </template>
          <template v-else-if="!target">
            <Unplug />
            <strong>{{ w.online.has(tab.id) ? '原数据库已不可用' : '连接数据库后查看 ER 图' }}</strong>
            <span>{{ profile?.name }} / {{ tab.db }}</span>
            <button
              v-if="profile && !w.online.has(tab.id)"
              class="btn primary"
              :disabled="w.busy.has(tab.id)"
              @click="reconnect(profile)"
            >
              连接数据库
            </button>
          </template>
          <template v-else-if="scope.length">
            <Workflow />
            <strong>从对象树拖入表，或在「选表」中勾选</strong>
            <button class="btn" @click="show(null)">显示全部表</button>
          </template>
          <template v-else>
            <Database />
            <strong>
              {{ error ? '无法显示 ER 图' : '当前范围没有可读表' }}
            </strong>
            <button v-if="schema" class="btn" @click="show(null, '')">查看全部模式</button>
          </template>
        </div>
        <div class="status line" v-if="catalog">
          <span class="name">{{ profile?.name }} / {{ tab.db }}{{ schema ? ' / ' + schema : '' }}</span>
          <span class="count">{{ cards.length }} 张表 · {{ links.length - virtualCount }} 条外键</span>
          <span v-if="virtualCount" class="violet">{{ virtualCount }} 条虚拟关系</span>
          <span class="grow" />
          <button v-if="cards.length < scope.length" class="link" @click="show(null)">
            显示全部 {{ scope.length }} 张表
          </button>
          <span v-else-if="!links.length" class="name">未找到可见外键，可添加虚拟关系</span>
          <span v-else class="hint">从对象树拖入表 · 滚轮缩放 · 点击连线查看关系</span>
        </div>
      </div>
      <SidePanel
        :open="showingDetails"
        :id="'er-details-' + tab.key"
        label="ER 详情"
        right
        class="details-side"
        v-model="rightWidth"
      >
        <ErDetails
          v-if="table && profile"
          :table
          :field
          :relation="selected"
          :kind="profile.kind"
          :note="local.notes[table.id]"
          @close="details = false"
          @focus="around"
          @pick="locate"
          @inspect="relation"
          @open="open"
          @query="query"
          @add="adding = true"
          @remove="deleteLink"
          @annotate="annotate"
        />
      </SidePanel>
    </div>
    <Modal v-if="saveName !== undefined" title="另存为 ER 图" @close="saveName = undefined">
      <form @submit.prevent="copyDiagram">
        <p class="sub">保存在 {{ tab.db }} 的「ER 图」分组，包含当前视图、注释和虚拟关系。</p>
        <input
          autofocus
          aria-label="ER 图名称"
          placeholder="例如 订单与支付"
          maxlength="80"
          v-model="saveName"
        />
        <p v-if="saveError" class="danger" role="alert">{{ saveError }}</p>
        <footer>
          <button class="btn" type="button" @click="saveName = undefined">取消</button>
          <button class="btn primary" :disabled="!saveName.trim()">保存并打开</button>
        </footer>
      </form>
    </Modal>
    <ErLink v-if="adding && tables.length" :tables :table :field @close="adding = false" @add="addLink" />
  </section>
</template>
<style scoped>
.er,
.stage,
.output {
  display: flex;
  min-height: 0;
  min-width: 0;
  flex: 1;
  position: relative;
}
.er,
.output {
  flex-direction: column;
  container-type: inline-size;
}
.stage {
  gap: var(--panel-gap);
}
.er .details-side {
  --side-min: 218px;
  --side-max: min(33vw, 40cqw);
}
.er .details-side :deep(aside) {
  border-radius: 0;
  border-width: 0 0 0 1px;
  box-shadow: none;
}
.actions {
  height: 40px;
  padding-inline: 9px;
  gap: 3px;
  overflow: auto;
  scrollbar-width: none;
}
.actions > button {
  padding: 5px 7px;
}
.actions .segments {
  padding: 2px;
}
.segments button {
  height: 25px;
  padding-inline: 9px;
}
.choose {
  gap: 4px;
}
.compact-mode {
  display: none;
}
.choose svg:last-child,
.picker svg {
  width: 13px;
}
.restore {
  margin-top: 3px;
  padding: 5px 9px;
  border-top: 1px solid var(--line);
  justify-content: space-between;
}
.dragging::after {
  content: '松开以添加表';
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  color: var(--blue);
  background: color-mix(in srgb, var(--select) 76%, transparent);
  border: 2px dashed var(--blue);
  pointer-events: none;
  font-weight: 600;
}
.focus-line {
  background: var(--stripe);
  border-bottom: 1px solid var(--line);
  gap: 4px;
  padding: 5px 12px;
  font-size: 12px;
}
.focus-line svg {
  color: var(--blue);
  height: 14px;
}
.focus-line strong {
  margin-inline: 2px 9px;
  font-family: var(--mono);
}
.focus-line .on {
  background: var(--select);
  color: var(--blue);
}
.empty {
  flex-direction: column;
  color: var(--sub);
  gap: 14px;
}
.empty strong {
  font-size: 14px;
}
.empty > svg {
  width: 32px;
  height: 32px;
  color: var(--muted);
}
.notice {
  padding: 8px 14px;
  font-size: 12px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--line);
}
.status {
  height: 30px;
  flex: none;
  font-size: 11px;
  padding: 0 12px;
  border-top: 1px solid var(--line);
  gap: 10px;
  color: var(--sub);
  white-space: nowrap;
  overflow: hidden;
}
.status .count {
  font-variant-numeric: tabular-nums;
}
.status .name:first-child {
  max-width: 29%;
  color: var(--fg);
  font-weight: 500;
}
@container (max-width: 925px) {
  .actions > button span,
  .hint {
    display: none;
  }
}
@container (max-width: 610px) {
  .actions {
    padding-inline: 4px;
    gap: 1px;
  }
  .actions > button {
    padding-inline: 4px;
  }
  .actions .picker {
    max-width: 82px;
  }
  .segments button {
    padding-inline: 5px;
  }
  .stage .details-side {
    --side-max: 240px;
  }
}
@container (max-width: 500px) {
  .actions .segments {
    display: none;
  }
  .compact-mode {
    display: flex;
  }
  .actions .picker {
    max-width: 72px;
    gap: 3px;
    padding-inline: 3px;
  }
  .status {
    gap: 5px;
    padding-inline: 6px;
  }
  .status .name:first-child {
    display: none;
  }
}
</style>
