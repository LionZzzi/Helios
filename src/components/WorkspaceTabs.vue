<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronDown,
  ChevronsRight,
  CodeXml,
  Copy,
  CopyPlus,
  CopyX,
  FilePlus2,
  ListX,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  SquarePen,
  Settings,
  Table2,
  TableProperties,
  Users,
  Workflow,
  X,
} from '@lucide/vue'
import { isProduction } from '../connections'
import type { Tab } from '../types'
import {
  activate,
  closeTabs,
  copy,
  duplicateQuery,
  newQuery,
  profileFor,
  sidebarOpen,
  tabTitle,
  tabTitleParts,
  toggleSidebar,
  w,
} from '../work'
import Modal from './Modal.vue'

const strip = ref<HTMLElement>()
const listOpen = ref(false)
const listButton = ref<HTMLButtonElement>()
const menu = ref<HTMLElement>()
const target = ref<Tab>()
const rename = ref<{ tab: Tab; name: string }>()
const closeActions = computed(() => {
  const tab = target.value
  if (!tab) return []
  const index = w.tabs.indexOf(tab)
  return [
    { label: '关闭标签页', icon: X, tabs: [tab] },
    { label: '关闭其他标签页', icon: CopyX, tabs: w.tabs.filter((t) => t !== tab) },
    { label: '关闭左侧标签页', icon: ArrowLeftToLine, tabs: w.tabs.slice(0, index) },
    { label: '关闭右侧标签页', icon: ArrowRightToLine, tabs: w.tabs.slice(index + 1) },
    { label: '关闭全部标签页', icon: ListX, tabs: w.tabs },
  ]
})

function dismiss() {
  listOpen.value = false
  target.value = undefined
}
function outside(e: PointerEvent) {
  if (!target.value && !listOpen.value) return
  const el = e.target as Node
  if (listOpen.value && listButton.value?.contains(el)) return
  if (!menu.value?.contains(el)) dismiss()
}
function escape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || (!target.value && !listOpen.value)) return
  e.preventDefault()
  e.stopPropagation()
  if (listOpen.value) listButton.value?.focus()
  else strip.value?.querySelector<HTMLElement>('.target')?.focus({ preventScroll: true })
  dismiss()
}
async function showMenu(e: MouseEvent | KeyboardEvent, tab: Tab) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const x = e instanceof MouseEvent && e.clientX ? e.clientX : rect.left
  const y = e instanceof MouseEvent && e.clientY ? e.clientY : rect.bottom
  listOpen.value = false
  target.value = tab
  await nextTick()
  const el = menu.value
  if (!el) return
  el.style.left = Math.max(6, Math.min(x, innerWidth - el.offsetWidth - 6)) + 'px'
  el.style.top = Math.max(6, Math.min(y, innerHeight - el.offsetHeight - 6)) + 'px'
  el.focus({ preventScroll: true })
  if (e instanceof KeyboardEvent) move(1)
}
function move(step: number) {
  const items = Array.from(menu.value!.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const index =
    current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length
  items[index]?.focus()
}
function saveName() {
  if (!rename.value?.name.trim()) return
  rename.value.tab.title = rename.value.name.trim()
  rename.value = undefined
}
// Resizing the strip or renaming a tab up to the selection can move its close button out of view.
watch(
  [strip, () => w.current, () => w.tabs.length],
  ([bar], _, cleanup) => {
    const selected = bar?.querySelector('.active')
    if (!bar || !selected) return
    let frame = 0
    const observer = new ResizeObserver((entries) => {
      // A stylesheet can change a tab's size during delivery in WebKit.
      // Keep scrolling out of the observer's layout pass, even for nonzero widths.
      if (frame || !entries.some((entry) => entry.contentRect.width > 0)) return
      frame = requestAnimationFrame(() => {
        frame = 0
        selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
    })
    observer.observe(bar)
    for (const tab of bar.children) {
      observer.observe(tab)
      if (tab === selected) break
    }
    cleanup(() => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    })
  },
  { flush: 'post' },
)
watch([() => w.module, () => w.current, () => w.tabs.length], dismiss)
onMounted(() => {
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('keydown', escape, true)
  window.addEventListener('blur', dismiss)
  window.addEventListener('resize', dismiss)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('keydown', escape, true)
  window.removeEventListener('blur', dismiss)
  window.removeEventListener('resize', dismiss)
})
</script>

<template>
  <div class="tabs">
    <button
      v-if="!sidebarOpen"
      class="expand-connections"
      aria-label="展开连接栏"
      aria-controls="connections"
      @click="toggleSidebar"
    >
      <ChevronsRight aria-hidden="true" />
    </button>
    <div
      class="strip"
      ref="strip"
      role="tablist"
      aria-label="工作区标签页"
      @wheel="
        (e) => {
          if (strip && !e.deltaX) strip.scrollLeft += e.deltaY
        }
      "
    >
      <div
        v-for="t in w.tabs"
        :key="t.key"
        class="tab"
        role="tab"
        tabindex="0"
        aria-haspopup="menu"
        :aria-selected="w.current === t.key"
        :class="{ active: w.current === t.key, target: target === t }"
        :title="[profileFor(t.id)?.name, tabTitle(t)].filter(Boolean).join(' / ')"
        @click="activate(t)"
        @keydown.enter.self.prevent="activate(t)"
        @keydown.space.self.prevent="activate(t)"
        @auxclick.middle="closeTabs([t])"
        @contextmenu.prevent="showMenu($event, t)"
        @keydown.shift.f10.prevent="showMenu($event, t)"
      >
        <LoaderCircle v-if="t.busy" class="spin" />
        <CodeXml v-else-if="t.type === 'query'" class="blue" />
        <Settings v-else-if="t.type === 'settings'" class="blue" />
        <Workflow v-else-if="t.type === 'er'" class="blue" />
        <TableProperties v-else-if="t.type === 'structure'" class="violet" />
        <Users v-else-if="t.type === 'access'" class="blue" />
        <Table2 v-else class="green" />
        <span class="env-tag" v-if="isProduction(profileFor(t.id), t.db)">生产</span>
        <LockKeyhole v-if="profileFor(t.id)?.readOnly" class="amber" />
        <span class="name">
          <span v-for="(part, i) in tabTitleParts(t)" :key="i" :class="{ 'tab-context': i === 1 }">
            {{ part }}
          </span>
        </span>
        <span class="tx-label" v-if="t.transaction">事务</span>
        <i v-if="t.dirty" class="dirty" />
        <button v-if="w.current === t.key" class="icon" title="关闭标签" @click.stop="closeTabs([t])">
          <X />
        </button>
      </div>
    </div>
    <button
      v-if="w.tabs.length"
      ref="listButton"
      class="all-tabs"
      title="打开的标签页"
      :aria-expanded="listOpen"
      @click="listOpen = !listOpen"
    >
      <ChevronDown />
    </button>
    <div v-if="listOpen" ref="menu" class="menu tabs-menu" @click="dismiss">
      <button
        v-for="t in w.tabs"
        :key="t.key"
        :class="{ on: w.current === t.key }"
        @click="activate(t)"
        @contextmenu.prevent="showMenu($event, t)"
        @keydown.shift.f10.prevent="showMenu($event, t)"
      >
        <span class="name">{{ tabTitle(t) }}</span>
      </button>
    </div>
  </div>
  <Teleport to="body">
    <div
      v-if="target"
      ref="menu"
      class="menu tab-menu"
      role="menu"
      aria-label="标签页操作"
      tabindex="-1"
      @click="dismiss"
      @contextmenu.prevent
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.tab="dismiss"
    >
      <button
        role="menuitem"
        @click="
          target.type === 'settings'
            ? newQuery()
            : newQuery('', target.id, target.db, target.table?.schema ?? target.schema ?? '')
        "
      >
        <FilePlus2 />
        新建查询
      </button>
      <template v-if="target.type === 'er'">
        <button role="menuitem" :disabled="!w.online.has(target.id)" @click="target.refresh++">
          <RefreshCw />
          刷新 ER 图
        </button>
      </template>
      <template v-else-if="target.type === 'access'">
        <button
          role="menuitem"
          :disabled="target.dirty || !w.online.has(target.id)"
          @click="target.refresh++"
        >
          <RefreshCw />
          刷新用户与权限
        </button>
      </template>
      <template v-else-if="target.table">
        <button
          role="menuitem"
          :disabled="target.busy || target.dirty || !w.online.has(target.id)"
          @click="target.refresh++"
        >
          <RefreshCw />
          {{ target.type === 'structure' ? '刷新结构' : '刷新数据' }}
        </button>
        <button role="menuitem" @click="copy(target.table.name)">
          <Copy />
          复制表名
        </button>
      </template>
      <template v-else-if="target.type === 'query'">
        <button role="menuitem" @click="duplicateQuery(target)">
          <CopyPlus />
          复制标签页
        </button>
        <button role="menuitem" @click="rename = { tab: target, name: target.title }">
          <SquarePen />
          重命名标签页
        </button>
        <button role="menuitem" :disabled="!target.sql.trim()" @click="copy(target.sql)">
          <Copy />
          复制 SQL
        </button>
      </template>
      <hr />
      <button
        v-for="action in closeActions"
        :key="action.label"
        role="menuitem"
        :disabled="!action.tabs.length || action.tabs.some((t) => t.busy)"
        @click="closeTabs(action.tabs)"
      >
        <component :is="action.icon" />
        {{ action.label }}
      </button>
    </div>
  </Teleport>
  <Modal v-if="rename" title="重命名标签页" :width="360" @close="rename = undefined">
    <form @submit.prevent="saveName">
      <input
        v-model="rename.name"
        aria-label="标签页名称"
        autofocus
        @focus="($event.target as HTMLInputElement).select()"
      />
      <footer>
        <button class="btn" type="button" @click="rename = undefined">取消</button>
        <button class="btn primary" :disabled="!rename.name.trim()">确定</button>
      </footer>
    </form>
  </Modal>
</template>

<style scoped>
.tab.target:not(.active) {
  color: var(--fg);
  background: var(--hover);
}
.tab:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: -2px;
}
.tab-menu {
  width: 180px;
  max-height: calc(100vh - 12px);
  overflow: auto;
  outline: none;
}
.tab-menu button {
  height: 28px;
  font-size: 12px;
}
.tab-menu svg {
  width: 14px;
  height: 14px;
  color: var(--sub);
}
</style>
