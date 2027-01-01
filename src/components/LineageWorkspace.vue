<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Check,
  ChevronDown,
  Database,
  LoaderCircle,
  RefreshCw,
  ScanSearch,
  Search,
  Square,
  Trash2,
} from '@lucide/vue'
import { w } from '../work'
import { useLineage } from '../lineage/useLineage'
import { useDatabaseGraph } from '../lineage/useDatabaseGraph'
import Lineage from './Lineage.vue'
import LineageSearch from './LineageSearch.vue'

const analysis = useLineage()
const scan = useDatabaseGraph(analysis)
const pane = ref<InstanceType<typeof Lineage>>()
const menu = ref(false)
const searching = ref(false)
const action = ref<HTMLButtonElement>()
const controls = ref<HTMLElement>()
const count = computed(() => scan.summary?.graph.nodes.length ?? 0)

function closeMenu() {
  menu.value = false
  action.value?.focus()
}
function toggleMenu() {
  menu.value = !menu.value
  if (menu.value && scan.postgres && scan.ready && !scan.loadingSchemas && !scan.schemas.length)
    void scan.listSchemas()
}
function start() {
  closeMenu()
  void scan.start()
}
function showScan() {
  closeMenu()
  scan.active = true
}
function clearScan() {
  closeMenu()
  scan.clear()
}
function manageConnections() {
  w.sidebar = true
  w.module = 'database'
}
function search() {
  menu.value = false
  searching.value = true
}
async function choose(database: boolean, id: string, column?: string) {
  searching.value = false
  scan.active = database
  await nextTick()
  pane.value?.choose(id, column)
}
function editing() {
  scan.active = false
  nextTick(() => pane.value?.focusEditor())
}
function key(event: KeyboardEvent) {
  if (w.module !== 'lineage' || document.querySelector('dialog[open]')) return
  if (event.key === 'Escape' && menu.value) closeMenu()
  if (
    !event.defaultPrevented &&
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'k'
  ) {
    event.preventDefault()
    search()
  }
}
function outside(event: Event) {
  if (menu.value && !controls.value?.contains(event.target as Node)) menu.value = false
}
onMounted(() => {
  window.addEventListener('keydown', key, true)
  window.addEventListener('pointerdown', outside, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', key, true)
  window.removeEventListener('pointerdown', outside, true)
})
watch(
  () => w.lineageInput,
  (input) => {
    if (input) {
      scan.active = false
      nextTick(() => pane.value?.openEditor())
    }
  },
  { flush: 'sync' },
)
watch(
  () => w.module,
  () => {
    menu.value = searching.value = false
  },
)
watch(
  () => [scan.connection, scan.database],
  () => {
    menu.value = searching.value = false
  },
)
</script>
<template>
  <Teleport to="#lineage-tools">
    <div class="tools" aria-label="血缘工具栏" role="group">
      <div v-if="scan.available.length" class="target">
        <Database class="green" />
        <label>
          <select
            aria-label="图谱连接"
            :value="scan.connection"
            @change="scan.setConnection(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="p in scan.available" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <ChevronDown />
        </label>
        <span>/</span>
        <label>
          <select v-model="scan.database" aria-label="图谱数据库">
            <option v-if="!scan.databases.length" value="">没有可用数据库</option>
            <option v-for="db in scan.databases" :key="db">{{ db }}</option>
          </select>
          <ChevronDown />
        </label>
      </div>
      <button v-else class="offline" @click="manageConnections">
        <Database />
        选择连接
      </button>
      <button
        class="lookup"
        aria-label="搜索血缘"
        title="搜索表、视图、字段或备注"
        aria-keyshortcuts="Meta+K Control+K"
        @click="search"
      >
        <Search />
        <span class="name">搜索对象、字段或备注</span>
        <kbd>⌘K</kbd>
      </button>
      <div ref="controls" class="scans">
        <button
          v-if="scan.progress"
          class="scan"
          aria-label="取消扫描"
          :title="scan.progress.stage + ' · 取消扫描'"
          @click="scan.cancel"
        >
          <LoaderCircle class="spin" />
          扫描中 {{ scan.progress.total ? scan.progress.current + '/' + scan.progress.total : '' }}
          <Square />
        </button>
        <template v-else>
          <button
            ref="action"
            class="scan"
            aria-label="扫描"
            :aria-expanded="menu"
            :disabled="!scan.ready"
            :title="scan.ready ? '选择扫描范围或查看扫描结果' : '需要活动连接'"
            @click="toggleMenu"
          >
            <Check v-if="scan.summary" class="green" />
            <ScanSearch v-else />
            {{ scan.summary ? '已扫描 ' + count + ' 个对象' : '扫描' }}
            <ChevronDown />
          </button>
          <button v-if="scan.summary" class="icon" title="刷新图谱" aria-label="刷新图谱" @click="start">
            <RefreshCw />
          </button>
        </template>
        <div v-if="menu" class="scan-menu" role="group" aria-label="扫描范围">
          <label v-if="scan.postgres" class="line">
            模式
            <select aria-label="扫描模式" v-model="scan.schema" :disabled="scan.loadingSchemas">
              <option value="">全部模式</option>
              <option v-if="scan.schema && !scan.schemas.includes(scan.schema)">{{ scan.schema }}</option>
              <option v-for="name in scan.schemas" :key="name">{{ name }}</option>
            </select>
          </label>
          <template v-if="scan.schemaError">
            <small v-if="!scan.active" class="danger" role="alert">{{ scan.schemaError }}</small>
            <button @click="scan.listSchemas" :disabled="scan.loadingSchemas">
              <RefreshCw />
              重新加载模式
            </button>
          </template>
          <button v-else @click="start" :disabled="!scan.ready || scan.loadingSchemas">
            <ScanSearch />
            {{ scan.schema ? '模式血缘扫描' : '全库血缘扫描' }}
          </button>
          <template v-if="scan.summary">
            <button aria-label="查看扫描结果" @click="showScan">
              <Database />
              查看扫描结果
              <span class="grow" />
              <small>{{ scan.updated }}</small>
            </button>
            <button @click="clearScan">
              <Trash2 />
              清除扫描结果
            </button>
          </template>
          <small>只读系统目录和定义，结果仅在本次会话保留。</small>
        </div>
      </div>
    </div>
  </Teleport>
  <KeepAlive>
    <Lineage
      ref="pane"
      :key="Number(scan.active)"
      :database-mode="scan.active"
      :analysis
      :scan
      @choose="choose"
      @editing="editing"
    />
  </KeepAlive>
  <LineageSearch v-if="searching" :analysis :scan @close="searching = false" @choose="choose" />
</template>
<style scoped>
.tools,
.target,
.target label,
.scans {
  display: flex;
  align-items: center;
  min-width: 0;
}
.tools {
  width: 100%;
  gap: 10px;
  font-size: 12px;
  font-weight: 450;
}
.tools svg {
  width: 14px;
}
.target,
.lookup {
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--surface);
  height: 30px;
}
.target {
  gap: 2px;
  padding: 0 4px 0 9px;
  max-width: 44%;
}
.target > span,
.offline,
.lookup {
  color: var(--sub);
}
.target label {
  position: relative;
}
.target label svg {
  position: absolute;
  right: 3px;
  pointer-events: none;
  color: var(--sub);
  width: 12px;
}
.target select {
  height: 25px;
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
  border: 0;
  padding: 0 18px 0 6px;
}
.target select:hover,
.scan[aria-expanded='true'] {
  background: var(--hover);
}
.lookup {
  flex: 1;
  justify-content: flex-start;
  min-width: 32px;
}
.lookup kbd {
  font: 11px var(--mono);
  margin-left: auto;
}
.scans {
  position: relative;
  flex: none;
}
.scan svg:last-child {
  width: 12px;
}
.scan-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 5px);
  z-index: 15;
  display: grid;
  gap: 3px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--raised);
  padding: 6px;
  width: 256px;
  box-shadow: var(--shadow);
  white-space: normal;
}
.scan-menu button {
  justify-content: flex-start;
  gap: 9px;
}
.scan-menu > small,
.scan-menu label {
  padding: 5px 8px;
  line-height: 1.6;
}
.scan-menu label select {
  flex: 1;
  appearance: auto;
  height: 28px;
}
@media (max-width: 1000px) {
  .tools {
    gap: 4px;
  }
  .lookup kbd {
    display: none;
  }
  .target select {
    max-width: 105px;
  }
}
@media (max-width: 820px) {
  .lookup .name {
    display: none;
  }
  .lookup {
    flex: none;
  }
  .scan svg:first-child {
    display: none;
  }
}
</style>
