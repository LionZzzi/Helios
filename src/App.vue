<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getCurrentWindow, type CloseRequestedEvent } from '@tauri-apps/api/window'
import {
  DatabaseZap,
  Network,
  FileInput,
  FolderOpen,
  LockKeyhole,
  FilePlus2,
  History,
  BookMarked,
  Sun,
  Moon,
  CodeXml,
  Table2,
  X,
  ChevronDown,
  LoaderCircle,
  FlaskConical,
  CheckCircle2,
  AlertCircle,
} from '@lucide/vue'
import Connection from './components/Connection.vue'
import ModuleRail from './components/ModuleRail.vue'
import Lineage from './components/Lineage.vue'
import SidePanel from './components/SidePanel.vue'
import Sidebar from './components/Sidebar.vue'
import Library from './components/Library.vue'
import Query from './components/Query.vue'
import DataGrid from './components/DataGrid.vue'
import Modal from './components/Modal.vue'
import ImportConnections from './components/ImportConnections.vue'
import { isProduction } from './connections'
import Welcome from './components/Welcome.vue'
import {
  w,
  active,
  activate,
  newQuery,
  closeTab,
  openScript,
  flushDrafts,
  profileFor,
  ask,
  open,
  sample,
  notify,
  inspectLineage,
} from './work'
import { desktop } from './api'
import { demoId, type Tab } from './types'

const strip = ref<HTMLDivElement>()
const inDatabase = computed(() => w.module === 'database')
const tabList = ref(false)
function toggle(name: 'library' | 'history') {
  w.panel = w.panel === name ? '' : name
}
function key(e: KeyboardEvent) {
  if (e.defaultPrevented || document.querySelector('dialog[open]')) return
  if (e.key === 'Escape' && inDatabase.value) {
    w.panel = ''
    tabList.value = false
  }
  if (!(e.metaKey || e.ctrlKey)) return
  const key = e.key.toLowerCase()
  if (!inDatabase.value) {
    if (key === 'w') {
      w.module = 'database'
      e.preventDefault()
      return
    }
    if (key === 'n' || key === 't' || (e.shiftKey && ['l', 'h'].includes(key))) w.module = 'database'
    else return
  }
  if (key === 'o') void openScript()
  else if (key === 'n') w.connection = {}
  else if (key === 't') newQuery()
  else if (key === 'b') w.sidebar = !w.sidebar
  else if (e.shiftKey && key === 'l') toggle('library')
  else if (e.shiftKey && key === 'h') toggle('history')
  else if (key === 'w' && active.value) void closeTab(active.value)
  else return
  e.preventDefault()
}
function title(t: Tab) {
  if (t.table) return t.table.name + '@' + t.db + (t.table.schema !== t.db ? '.' + t.table.schema : '')
  return t.title + (t.db ? '@' + t.db : '') + (t.schema ? '.' + t.schema : '')
}
function closeList() {
  tabList.value = false
}
watch(
  () => w.current,
  () => {
    strip.value?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  },
  { flush: 'post' },
)
watch(
  () => w.dark,
  (dark) => {
    if (desktop)
      void getCurrentWindow()
        .setTheme(dark ? 'dark' : 'light')
        .catch(() => {})
  },
  { immediate: true },
)
let unlisten: (() => void) | undefined
async function guard(e: CloseRequestedEvent) {
  const stored = flushDrafts()
  if (
    !w.lineageDirty &&
    !w.tabs.some(
      (t) =>
        (t.dirty && (t.table || t.id === demoId || !stored || !w.keepDrafts)) || t.busy || t.transaction,
    )
  )
    return
  e.preventDefault()
  if (w.tabs.some((t) => t.busy)) return notify('请等待当前操作完成')
  if (
    await ask(
      '退出 Helios？',
      '尚未提交的事务会回滚，未持久化的编辑内容将丢弃。',
      '丢弃并退出',
      undefined,
      true,
    )
  ) {
    await getCurrentWindow().destroy()
  }
}
onMounted(async () => {
  window.addEventListener('keydown', key)
  window.addEventListener('click', closeList)
  if (desktop) unlisten = await getCurrentWindow().onCloseRequested(guard)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', key)
  window.removeEventListener('click', closeList)
  unlisten?.()
})
</script>
<template>
  <header class="toolbar bar" data-tauri-drag-region>
    <span v-if="desktop" class="traffic" data-tauri-drag-region />
    <img v-else class="appicon" src="../app-icon.png" alt="Helios" />
    <template v-if="inDatabase">
      <button class="create-action" title="新建连接 (⌘N)" @click="w.connection = {}">
        <DatabaseZap />
        新建连接
      </button>
      <button class="create-action" title="新建查询 (⌘T)" @click="newQuery()">
        <FilePlus2 />
        新建查询
      </button>
      <button class="create-action" title="打开 SQL 文件 (⌘O)" @click="openScript">
        <FolderOpen />
        打开 SQL
      </button>
      <div class="grow" data-tauri-drag-region />
      <button
        v-if="w.tabs.length && !w.online.has(demoId)"
        class="icon"
        title="查看离线示例"
        :disabled="w.busy.has(demoId)"
        @click="open(sample)"
      >
        <FlaskConical />
      </button>
      <button
        v-if="w.online.has(demoId) && (active?.id ?? w.chosen) === demoId"
        class="demo-mark"
        @click="open(sample)"
        title="查看演示表 · 仅在本机内存中运行"
      >
        <FlaskConical />
        离线演示
      </button>
      <button
        class="icon"
        title="SQL 库 (⌘⇧L)"
        :class="{ on: w.panel === 'library' }"
        @click="toggle('library')"
      >
        <BookMarked />
      </button>
      <button
        class="icon"
        title="执行历史 (⌘⇧H)"
        :class="{ on: w.panel === 'history' }"
        @click="toggle('history')"
      >
        <History />
      </button>
    </template>
    <template v-else>
      <strong class="line lineage-title" data-tauri-drag-region>
        <Network class="blue" />
        血缘分析
      </strong>
      <div class="grow" data-tauri-drag-region />
      <button
        v-if="active?.type === 'query'"
        :disabled="!active.sql.trim()"
        @click="inspectLineage(active, active.sql)"
      >
        <FileInput />
        从当前查询导入
      </button>
    </template>
    <button class="icon" :title="w.dark ? '切换到浅色' : '切换到深色'" @click="w.dark = !w.dark">
      <Moon v-if="w.dark" />
      <Sun v-else />
    </button>
  </header>
  <main :class="{ 'both-sides': inDatabase && w.sidebar && w.panel }">
    <ModuleRail />
    <SidePanel id="connections" label="连接" v-show="inDatabase && w.sidebar" v-model="w.leftWidth">
      <Sidebar aria-label="连接" />
    </SidePanel>
    <div class="workspace" role="region" aria-label="工作区" v-show="inDatabase">
      <Welcome v-if="!w.tabs.length" />
      <div v-else class="tabs">
        <div
          class="strip"
          ref="strip"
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
            :class="{ active: w.current === t.key }"
            @click="activate(t)"
            :title="[profileFor(t.id)?.name, title(t)].filter(Boolean).join(' / ')"
            @auxclick.middle="closeTab(t)"
          >
            <LoaderCircle v-if="t.busy" class="spin" />
            <CodeXml v-else-if="t.type === 'query'" class="blue" />
            <Table2 v-else class="green" />
            <span class="env-tag" v-if="isProduction(profileFor(t.id), t.db)">生产</span>
            <LockKeyhole v-if="profileFor(t.id)?.readOnly" class="amber" />
            <span class="name">{{ title(t) }}</span>
            <span class="tx-label" v-if="t.transaction">事务</span>
            <i v-if="t.dirty" class="dirty" />
            <button class="icon" title="关闭标签" @click.stop="closeTab(t)"><X /></button>
          </div>
        </div>
        <button class="all-tabs" title="打开的标签页" @click.stop="tabList = !tabList">
          <ChevronDown />
        </button>
        <div v-if="tabList" class="menu tabs-menu">
          <button v-for="t in w.tabs" :key="t.key" @click="activate(t)">{{ title(t) }}</button>
        </div>
      </div>
      <template v-for="t in w.tabs" :key="t.key">
        <component :is="t.type === 'query' ? Query : DataGrid" v-show="t.key === w.current" :tab="t" />
      </template>
    </div>
    <SidePanel id="reference" label="右侧" right v-if="w.panel" v-show="inDatabase" v-model="w.rightWidth">
      <Library :key="w.panel" :aria-label="w.panel === 'library' ? 'SQL 库' : '执行历史'" />
    </SidePanel>
    <KeepAlive>
      <Lineage v-if="!inDatabase" />
    </KeepAlive>
  </main>
  <ImportConnections v-if="w.importing" @close="w.importing = false" />
  <Connection v-if="w.connection" />
  <Modal
    v-if="w.confirm"
    :title="w.confirm.title"
    :width="w.confirm.code ? 560 : 412"
    @close="w.confirm?.answer(false)"
  >
    <p class="detail">{{ w.confirm.detail }}</p>
    <pre v-if="w.confirm.code" class="preview">{{ w.confirm.code }}</pre>
    <footer>
      <button class="btn" autofocus @click="w.confirm.answer(false)">取消</button>
      <button
        class="btn"
        :class="w.confirm.danger ? 'destructive' : 'primary'"
        @click="w.confirm.answer(true)"
      >
        {{ w.confirm.accept }}
      </button>
    </footer>
  </Modal>
  <div class="toast" :class="{ error: w.isError }" role="status" v-if="w.toast" @click="w.toast = ''">
    <AlertCircle v-if="w.isError" />
    <CheckCircle2 v-else />
    {{ w.toast }}
  </div>
</template>
