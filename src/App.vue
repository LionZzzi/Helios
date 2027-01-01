<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getCurrentWindow, type CloseRequestedEvent } from '@tauri-apps/api/window'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { dark, prefs, fontFamily, shortcutTitle } from './preferences'
import { actions, shortcutCode } from './shortcuts'
import {
  DatabaseZap,
  ArrowRightLeft,
  LoaderCircle,
  Network,
  Workflow,
  Waypoints,
  FileInput,
  FolderOpen,
  FilePlus2,
  History,
  BookMarked,
  Sun,
  Moon,
  Settings,
  CheckCircle2,
  AlertCircle,
} from '@lucide/vue'
import Connection from './components/Connection.vue'
import ModuleRail from './components/ModuleRail.vue'
import SidePanel from './components/SidePanel.vue'
import Sidebar from './components/Sidebar.vue'
import Library from './components/Library.vue'
import DdlPanel from './components/DdlPanel.vue'
import Query from './components/Query.vue'
import DataGrid from './components/DataGrid.vue'
import StructureEditor from './components/StructureEditor.vue'
import AccessPanel from './components/AccessPanel.vue'
import Modal from './components/Modal.vue'
import ImportConnections from './components/ImportConnections.vue'
import WorkspaceTabs from './components/WorkspaceTabs.vue'
import Welcome from './components/Welcome.vue'
import {
  w,
  active,
  erFocused,
  sidebarOpen,
  toggleSidebar,
  openEr,
  openSettings,
  updatePreferences,
  newQuery,
  closeTabs,
  openScript,
  flushDrafts,
  ask,
  notify,
  inspectLineage,
} from './work'
import { desktop } from './api'

const Lineage = defineAsyncComponent(() => import('./components/Lineage.vue'))
const ErDiagram = defineAsyncComponent(() => import('./components/ErDiagram.vue'))
const DataTransfer = defineAsyncComponent(() => import('./components/DataTransfer.vue'))
const transferOpen = ref(false)
const transferring = ref(false)
const transferHidden = ref(false)
const inDatabase = computed(() => w.module === 'database')
const tabViews = {
  settings: defineAsyncComponent(() => import('./components/SettingsPage.vue')),
  query: Query,
  table: DataGrid,
  structure: StructureEditor,
  access: AccessPanel,
  er: ErDiagram,
}
const referenceOpen = computed(() => !!w.panel && !erFocused.value)
const panelWidth = computed(() => (typeof w.panel === 'object' ? 'ddlWidth' : 'rightWidth'))
const appWindow = desktop ? getCurrentWindow() : undefined
const macOS = navigator.platform.startsWith('Mac')
const windowMode = ref<'normal' | 'maximized' | 'fullscreen'>('normal')

async function syncWindowMode() {
  if (!appWindow) return
  const [fullscreen, maximized] = await Promise.all([
    appWindow.isFullscreen(),
    appWindow.isMaximized(),
  ]).catch(() => [false, false])
  windowMode.value = fullscreen ? 'fullscreen' : maximized ? 'maximized' : 'normal'
}

function toggle(name: 'library' | 'history') {
  if (active.value?.erFocus) {
    active.value.erFocus = false
    w.panel = name
    return
  }
  w.panel = w.panel === name ? '' : name
}
function showTransfer() {
  transferHidden.value = false
  transferOpen.value = true
}
function key(e: KeyboardEvent) {
  if (e.defaultPrevented || document.querySelector('dialog[open]')) return
  if (
    e.key === 'F5' &&
    inDatabase.value &&
    (active.value?.type === 'structure' || active.value?.type === 'access' || active.value?.type === 'er')
  ) {
    e.preventDefault()
    if (!active.value.busy && !active.value.dirty && w.online.has(active.value.id)) active.value.refresh++
    return
  }
  if (e.key === 'Escape' && inDatabase.value) {
    if (active.value?.erFocus) active.value.erFocus = false
    else w.panel = ''
  }
}
// Resolve workspace bindings before CodeMirror handles its own editing commands.
function workspaceShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || document.querySelector('dialog[open]')) return
  if (e.target instanceof HTMLElement && e.target.hasAttribute('data-record-shortcut')) return
  const code = shortcutCode(e)
  if (!code) return
  const action = actions.find((k) => prefs[k] === code)
  if (!action || action === 'executeKey' || action === 'executeAllKey') return
  if (!inDatabase.value && (action === 'openFileKey' || action === 'sidebarKey')) return
  if (inDatabase.value && action === 'closeTabKey' && !active.value) return
  e.preventDefault()
  e.stopPropagation()
  if (action === 'settingsKey') {
    openSettings()
    return
  }
  if (!inDatabase.value) {
    w.module = 'database'
    if (action === 'closeTabKey') return
  }
  if (action === 'openFileKey') void openScript()
  else if (action === 'newConnectionKey') w.connection = {}
  else if (action === 'newQueryKey') newQuery()
  else if (action === 'sidebarKey') toggleSidebar()
  else if (action === 'libraryKey') toggle('library')
  else if (action === 'historyKey') toggle('history')
  else if (action === 'closeTabKey' && active.value) void closeTabs([active.value])
}
watch(
  () => prefs.theme,
  (theme) => {
    void appWindow?.setTheme(theme === 'system' ? null : theme).catch(() => {})
  },
  { immediate: true },
)
watch(
  () => [prefs.editorFont, prefs.editorSize],
  () => {
    const style = document.documentElement.style
    style.setProperty('--editor-font', fontFamily(prefs.editorFont))
    style.setProperty('--editor-size', prefs.editorSize + 'px')
  },
  { immediate: true },
)
watch(
  () => prefs.zoom,
  async (percent, previous) => {
    if (!previous && percent === 100) return
    if (!desktop) {
      document.documentElement.style.zoom = String(percent / 100)
      return
    }
    try {
      await getCurrentWebview().setZoom(percent / 100)
    } catch {
      notify('无法调整窗口缩放', true)
    }
  },
  { immediate: true },
)
let unlistenClose: (() => void) | undefined
let unlistenResize: (() => void) | undefined
async function guard(e: CloseRequestedEvent) {
  const stored = flushDrafts()
  if (transferring.value) {
    e.preventDefault()
    transferHidden.value = false
    return
  }
  if (
    !w.lineageDirty &&
    !w.tabs.some(
      (t) => (t.dirty && (t.type !== 'query' || !stored || !prefs.keepDrafts)) || t.busy || t.transaction,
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
    await appWindow?.destroy()
  }
}
onMounted(async () => {
  window.addEventListener('keydown', workspaceShortcut, true)
  window.addEventListener('keydown', key)
  if (!appWindow) return
  unlistenClose = await appWindow.onCloseRequested(guard)
  if (macOS) {
    unlistenResize = await appWindow.onResized(syncWindowMode)
    await syncWindowMode()
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', workspaceShortcut, true)
  window.removeEventListener('keydown', key)
  unlistenClose?.()
  unlistenResize?.()
})
</script>
<template>
  <header class="toolbar bar" data-tauri-drag-region>
    <img v-if="!desktop" class="appicon" src="../app-icon.png" alt="Helios" />
    <span
      v-else-if="macOS && windowMode !== 'fullscreen'"
      class="traffic"
      :class="{ maximized: windowMode === 'maximized' }"
      data-tauri-drag-region
    />
    <template v-if="inDatabase">
      <button class="create-action" :title="shortcutTitle('newConnectionKey')" @click="w.connection = {}">
        <DatabaseZap />
        新建连接
      </button>
      <button class="create-action" :title="shortcutTitle('newQueryKey')" @click="newQuery()">
        <FilePlus2 />
        新建查询
      </button>
      <button class="create-action" :title="shortcutTitle('openFileKey')" @click="openScript">
        <FolderOpen />
        打开 SQL
      </button>
      <button
        class="create-action"
        title="数据传输"
        :class="{ blue: transferHidden }"
        @click="showTransfer"
      >
        <LoaderCircle v-if="transferring" class="spin" />
        <ArrowRightLeft v-else />
        {{ transferring ? '数据传输中' : transferHidden ? '查看传输结果' : '数据传输' }}
      </button>
      <button
        class="create-action"
        :title="w.online.has(w.chosen) && w.db ? '查看 ER 图 · ' + w.db : '连接并选择数据库后查看 ER 图'"
        :disabled="!w.online.has(w.chosen) || !w.databases[w.chosen]?.includes(w.db)"
        @click="openEr(w.chosen, w.db)"
      >
        <Workflow />
        ER 图
      </button>
      <div class="grow" data-tauri-drag-region />
      <button
        class="icon"
        :title="shortcutTitle('libraryKey')"
        :class="{ on: w.panel === 'library' }"
        @click="toggle('library')"
      >
        <BookMarked />
      </button>
      <button
        class="icon"
        :title="shortcutTitle('historyKey')"
        :class="{ on: w.panel === 'history' }"
        @click="toggle('history')"
      >
        <History />
      </button>
    </template>
    <template v-else-if="w.module === 'graph'">
      <strong class="line lineage-title" data-tauri-drag-region>
        <Waypoints class="blue" />
        血缘图谱
      </strong>
      <div class="grow" data-tauri-drag-region />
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
        @click="inspectLineage(active, { mode: 'sql', sql: active.sql })"
      >
        <FileInput />
        从当前查询导入
      </button>
    </template>
    <button
      class="icon"
      :title="dark ? '切换到浅色' : '切换到深色'"
      @click="updatePreferences({ theme: dark ? 'light' : 'dark' })"
    >
      <Moon v-if="dark" />
      <Sun v-else />
    </button>
    <button
      class="icon"
      aria-label="全局设置"
      :title="shortcutTitle('settingsKey')"
      :class="{ on: inDatabase && active?.type === 'settings' }"
      @click="openSettings()"
    >
      <Settings />
    </button>
  </header>
  <main :class="{ 'both-sides': inDatabase && sidebarOpen && referenceOpen }">
    <ModuleRail />
    <SidePanel id="connections" label="连接" v-show="inDatabase" :open="sidebarOpen" v-model="w.leftWidth">
      <Sidebar aria-label="连接" />
    </SidePanel>
    <div class="workspace" role="region" aria-label="工作区" v-show="inDatabase">
      <WorkspaceTabs v-if="w.tabs.length || !w.sidebar" />
      <Welcome v-if="!w.tabs.length" />
      <template v-for="t in w.tabs" :key="t.key">
        <component :is="tabViews[t.type]" v-show="t.key === w.current" :tab="t" />
      </template>
    </div>
    <SidePanel
      id="reference"
      label="右侧"
      right
      :open="referenceOpen"
      v-show="inDatabase"
      v-model="w[panelWidth]"
    >
      <Transition name="library">
        <DdlPanel v-if="typeof w.panel === 'object'" :target="w.panel" />
        <Library
          v-else-if="w.panel"
          :key="w.panel"
          :aria-label="w.panel === 'library' ? 'SQL 库' : '执行历史'"
        />
      </Transition>
    </SidePanel>
    <KeepAlive>
      <Lineage v-if="!inDatabase" :key="w.module" :database-mode="w.module === 'graph'" />
    </KeepAlive>
  </main>
  <DataTransfer
    v-if="transferOpen"
    v-model:hidden="transferHidden"
    @close="transferOpen = false"
    @running="transferring = $event"
  />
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
