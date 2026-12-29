<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Table2,
  Columns3,
  Network,
  FileCode2,
  Eraser,
  FlaskConical,
  LoaderCircle,
  ChevronDown,
  Database,
  CircleAlert,
  ArrowRight,
  ShieldCheck,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Info,
  Unplug,
} from '@lucide/vue'
import { ask, w } from '../work'
import { demoId } from '../types'
import { sampleSql, useLineage } from '../lineage/useLineage'
import { labelModes, objectName, type LabelMode } from '../lineage/model'
import { fieldGraph } from '../lineage/fields'
import { useFieldNavigation } from '../lineage/navigation'
import SidePanel from './SidePanel.vue'
import LineageEditor from './LineageEditor.vue'
import LineageDetails from './LineageDetails.vue'
import LineageGraph from './LineageGraph.vue'
import FieldNavigationBar from './FieldNavigationBar.vue'
import FieldSearch from './FieldSearch.vue'

const {
  sql,
  dialect,
  result,
  supplement,
  showSupplement,
  parsing,
  loading,
  error,
  catalogError,
  selected,
  available,
  connection,
  setConnection,
  profile,
  databases,
  database,
  schema,
  nodes,
  edges,
  current,
  physical,
  matched,
  analyze,
  enableDemo,
  supplementFromDatabase,
  resetCatalog,
} = useLineage()
const editorWidth = ref(334)
const editorOpen = ref(true)
const fieldMode = ref(false)
const labelMode = ref<LabelMode>('both')
// Details also need the confirmed column mappings in an enriched table view.
const fieldData = computed(() =>
  result.value && (fieldMode.value || showSupplement.value) ? fieldGraph(nodes.value) : undefined,
)
const fields = computed(() => (fieldMode.value ? fieldData.value : undefined))
const nav = useFieldNavigation(fields, selected)
const finder = ref<InstanceType<typeof FieldSearch>>()
function followSource(id: string, column: string) {
  nav.select(id, fields.value?.find(id, column))
}
const isExample = computed(() => sql.value === sampleSql)
const issues = computed(() => supplement.value?.nodes.filter((n) => n.issue) ?? [])
const notes = computed(() => [
  ...(result.value?.warnings ?? []).map((text) => 'SQL 静态 · ' + text),
  ...(showSupplement.value
    ? [
        ...(supplement.value?.warnings ?? []),
        ...issues.value.map((n) => objectName(n) + ' · ' + n.issue),
      ].map((text) => '数据库补充 · ' + text)
    : []),
])
async function loadSample() {
  if (w.lineageDirty && !(await ask('载入示例？', '示例将替换当前面板中的 SQL。', '载入示例'))) return
  w.lineageDirty = false
  sql.value = sampleSql
  analyze()
}
function reset() {
  sql.value = ''
  w.lineageDirty = false
}
function manageConnections() {
  w.sidebar = true
  w.module = 'database'
}
</script>

<template>
  <section class="lineage" aria-label="血缘工作区">
    <SidePanel
      v-show="editorOpen"
      id="lineage-input"
      class="input-side"
      label="SQL 输入"
      v-model="editorWidth"
    >
      <aside aria-label="分析设置">
        <div class="bar input-head">
          <FileCode2 class="blue" />
          <strong>{{ isExample ? '示例 SQL' : '输入 SQL' }}</strong>
          <span class="grow" />
          <div class="drop dialect">
            <select aria-label="SQL 方言" v-model="dialect">
              <option value="mysql">MySQL</option>
              <option value="postgres">PostgreSQL</option>
            </select>
            <ChevronDown />
          </div>
          <button class="icon" title="收起 SQL 面板" @click="editorOpen = false"><PanelLeftClose /></button>
        </div>
        <LineageEditor
          v-model="sql"
          :dialect
          @analyze="analyze"
          @edit="w.lineageDirty = !!sql.trim() && !isExample"
        />
        <div class="actions">
          <button title="载入示例 SQL" @click="loadSample">
            <FlaskConical />
            示例
          </button>
          <button class="icon" title="清空 SQL" :disabled="!sql" @click="reset"><Eraser /></button>
          <span class="grow" />
          <button
            class="btn primary analyze"
            aria-label="静态分析"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            :disabled="!sql.trim() || parsing"
            @click="analyze"
          >
            <LoaderCircle v-if="parsing" class="spin" />
            <Network v-else />
            静态分析
            <kbd>⌘↵</kbd>
          </button>
        </div>
        <div class="privacy">
          <ShieldCheck />
          本地解析，不执行 SQL
        </div>
        <div class="catalog">
          <div class="line">
            <Database class="green" />
            <strong>数据库补充</strong>
            <small>可选</small>
            <span class="grow" />
            <button class="link" @click="manageConnections">
              管理连接
              <ArrowRight />
            </button>
          </div>
          <template v-if="available.length">
            <div class="drop">
              <select
                aria-label="补充连接"
                :value="connection"
                @change="setConnection(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="item in available" :key="item.id" :value="item.id">{{ item.name }}</option>
              </select>
              <ChevronDown />
            </div>
            <div class="line">
              <div class="drop">
                <select aria-label="补充数据库" v-model="database">
                  <option v-if="!databases.length" value="">没有可用数据库</option>
                  <option v-for="db in databases" :key="db" :value="db">{{ db }}</option>
                </select>
                <ChevronDown />
              </div>
              <input
                v-if="profile?.kind === 'postgres'"
                type="text"
                v-model="schema"
                placeholder="public"
                aria-label="默认模式"
                title="未指定模式的对象按此模式查找"
              />
            </div>
            <button v-if="loading" class="btn" @click="resetCatalog">
              <LoaderCircle class="spin" />
              停止补充
            </button>
            <button v-else class="btn" :disabled="!database || !physical" @click="supplementFromDatabase">
              <Layers />
              {{ supplement ? '刷新元数据' : '补充元数据' }}
            </button>
            <small v-if="supplement" role="status" class="summary">
              已匹配 {{ matched }} 个对象{{ issues.length ? '，' + issues.length + ' 个未匹配' : '' }}
            </small>
            <small v-else-if="result && !physical">SQL 未引用可查询的表或视图。</small>
            <small v-else>只读取字段、备注和视图依赖，不读取数据行。</small>
          </template>
          <template v-else>
            <p>当前没有活动连接。连接后可补充表和字段备注、字段类型、主键及视图上游。</p>
            <button class="btn" :disabled="w.busy.has(demoId)" @click="enableDemo">
              <FlaskConical />
              连接演示库
            </button>
          </template>
          <span v-if="catalogError" role="alert" class="danger">{{ catalogError }}</span>
        </div>
      </aside>
    </SidePanel>
    <div class="workspace lineage-output" @keydown="nav.key">
      <div class="bar graph-head" :class="{ enhanced: showSupplement }">
        <button v-if="!editorOpen" class="icon" title="展开 SQL 面板" @click="editorOpen = true">
          <PanelLeftOpen />
        </button>
        <div class="segments modes" role="group" aria-label="血缘层级">
          <button :class="{ on: !fieldMode }" :aria-pressed="!fieldMode" @click="fieldMode = false">
            <Table2 />
            表级血缘
          </button>
          <button :class="{ on: fieldMode }" :aria-pressed="fieldMode" @click="fieldMode = true">
            <Columns3 />
            字段血缘
          </button>
        </div>
        <small v-if="result" class="counts">
          <template v-if="nav.isolated && nav.trace">
            {{ nav.trace.rows.size }} 个字段 · {{ nav.trace.links.size }} 条字段关系
          </template>
          <template v-else>
            {{ nodes.length }} 个对象 ·
            {{ fields ? fields.links.length + ' 条字段关系' : edges.length + ' 条关系' }}
          </template>
        </small>
        <span class="grow" />
        <template v-if="showSupplement">
          <div class="segments labels" role="group" aria-label="图谱标签">
            <button
              v-for="(label, mode) in labelModes"
              :key="mode"
              :class="{ on: labelMode === mode }"
              :aria-pressed="labelMode === mode"
              @click="labelMode = mode"
            >
              {{ label }}
            </button>
          </div>
          <div class="drop compact-labels">
            <select aria-label="图谱标签" v-model="labelMode">
              <option v-for="(label, mode) in labelModes" :key="mode" :value="mode">{{ label }}</option>
            </select>
            <ChevronDown />
          </div>
        </template>
        <div v-if="supplement" class="segments" role="group" aria-label="元数据显示">
          <button
            :class="{ on: !showSupplement }"
            :aria-pressed="!showSupplement"
            @click="showSupplement = false"
          >
            仅看静态
          </button>
          <button
            :class="{ on: showSupplement }"
            :aria-pressed="showSupplement"
            @click="showSupplement = true"
          >
            显示补充
          </button>
        </div>
        <div v-else class="static-key">
          <Unplug />
          无需连接
        </div>
      </div>
      <div v-if="result" class="legend" :class="{ navigating: fields }">
        <span>
          <i />
          SQL 静态
        </span>
        <span v-if="showSupplement" class="catalog-key">
          <i />
          数据库补充
        </span>
        <span v-if="showSupplement" class="name target">
          {{ profile?.name }} / {{ database
          }}{{ profile?.kind === 'postgres' ? ' / ' + (schema.trim() || 'public') : '' }}
        </span>
        <FieldNavigationBar v-if="fields" :fields :nav>
          <FieldSearch ref="finder" :fields :nodes @select="nav.select" />
        </FieldNavigationBar>
      </div>
      <div v-if="notes.length" class="notes">
        <details>
          <summary>
            <Info />
            <span>{{ notes.length }} 条提示</span>
            <span class="name">{{ notes[0] }}</span>
            <ChevronDown />
          </summary>
          <div class="messages">
            <div v-for="(note, i) in notes" :key="i">{{ note }}</div>
          </div>
        </details>
      </div>
      <div v-if="result" class="split">
        <LineageGraph
          :nodes
          :edges
          :selected
          :field-data
          :field-mode
          :label-mode
          :active-row="nav.active"
          :trace="nav.trace"
          :path="nav.path"
          :isolated="nav.isolated"
          @browse="finder?.open($event)"
          @select="nav.select"
          @jump="nav.jump"
        />
        <LineageDetails
          v-if="current"
          :node="current"
          :rows="fieldData?.rows.get(current.id)"
          :nodes
          :edges
          :active-row="nav.active"
          :fields
          :trace="nav.trace"
          :root="nav.root"
          @inspect="nav.inspect"
          :related="nav.isolated ? nav.trace?.rows : undefined"
          :enhanced="showSupplement"
          @select="followSource"
        />
      </div>
      <div class="empty" v-else-if="parsing">
        <LoaderCircle class="spin" />
        正在本地解析…
      </div>
      <div class="empty" role="alert" v-else-if="error">
        <CircleAlert class="amber" />
        <strong>无法解析 SQL</strong>
        <span>{{ error }}</span>
      </div>
      <div class="empty" v-else>
        <Network />
        <strong>{{ sql.trim() ? 'SQL 已更改，请重新分析' : '输入 SQL 查看血缘' }}</strong>
        <span>支持 SELECT、CTE、子查询和视图定义</span>
        <button class="link" @click="loadSample">载入示例</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.lineage {
  display: flex;
  flex: 1;
  min-width: 0;
  gap: var(--panel-gap);
  min-height: 0;
}
.lineage .input-side {
  min-width: 272px;
  max-width: 42vw;
}
.input-head,
.graph-head {
  height: 43px;
  padding-inline: 13px 8px;
  gap: 8px;
}
strong {
  font-size: 13px;
}
button,
select,
input {
  font-size: 12px;
}
.drop {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}
.drop svg {
  position: absolute;
  right: 7px;
  width: 13px;
  pointer-events: none;
  color: var(--sub);
}
.drop select {
  height: 29px;
  padding-inline: 10px 26px;
  overflow: hidden;
  text-overflow: ellipsis;
}
input {
  flex: 1;
  min-width: 0;
  height: 29px;
}
.dialect {
  flex: none;
}
.dialect select {
  background: var(--strip);
  border: 0;
  height: 25px;
  padding-left: 8px;
  border-radius: 5px;
}
.actions,
.privacy,
.legend,
.legend span,
.static-key,
.notes summary {
  display: flex;
  align-items: center;
  gap: 6px;
}
.actions {
  border-top: 1px solid var(--line);
  padding: 10px 12px 6px;
  gap: 2px;
}
.actions button:not(.analyze) {
  color: var(--sub);
}
.actions svg,
.catalog svg,
.static-key svg {
  width: 14px;
  height: 14px;
}
.analyze {
  padding: 7px 10px;
}
kbd {
  font: 11px var(--mono);
  opacity: 0.75;
  margin-left: 5px;
}
.privacy,
.static-key,
.legend,
.catalog p {
  font-size: 12px;
  color: var(--sub);
}
.privacy {
  font-size: 11px;
  padding: 2px 14px 12px;
}
.privacy svg,
.catalog .link svg {
  width: 13px;
  height: 13px;
}
.catalog {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--line);
  padding: 14px;
  background: var(--chrome);
  font-size: 12px;
  flex: none;
  overflow-wrap: anywhere;
  max-height: 54%;
  overflow: auto;
}
.catalog .drop {
  flex-shrink: 0;
}
.catalog .link {
  font-size: 11px;
  padding: 1px;
  gap: 2px;
}
.catalog p {
  margin: 0;
  line-height: 1.7;
}
.catalog .btn {
  width: 100%;
  min-height: 30px;
}
.catalog .btn:hover:not(:disabled) {
  background: var(--hover);
}
.catalog small {
  font-size: 11px;
}
.lineage-output {
  container-type: inline-size;
}
.split {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.graph-head {
  padding-right: 14px;
}
.segments {
  padding: 2px;
}
.segments button {
  height: 25px;
  font-size: 12px;
  padding-inline: 10px;
}
.modes .on {
  color: var(--blue);
  font-weight: 600;
}
.compact-labels {
  display: none;
  flex: none;
}
.modes svg {
  width: 14px;
  height: 14px;
}
.legend {
  padding: 9px 16px;
  border-bottom: 1px solid var(--line);
  font-size: 11px;
  gap: 17px;
  background: var(--stripe);
  flex: none;
}
.legend span:not(.target) {
  flex: none;
}
.legend i {
  width: 21px;
  border-top: 2px solid var(--blue);
}
.legend .catalog-key i {
  border-color: var(--green);
  border-top-style: dashed;
}
.legend .target {
  display: block;
  margin-left: auto;
}
.legend.navigating {
  flex-wrap: wrap;
  row-gap: 3px;
  padding-block: 4px;
}
.navigating .target {
  flex: 1 1 0;
  margin: 0;
  min-width: 0;
}
.notes {
  padding: 5px 14px;
  background: color-mix(in srgb, var(--amber) 7%, var(--surface));
  font-size: 12px;
  line-height: 1.6;
  max-height: 21%;
  overflow: auto;
  flex: none;
}
.notes summary {
  cursor: pointer;
  list-style: none;
}
.notes summary span:first-of-type {
  flex: none;
}
.notes details[open] summary .name {
  display: none;
}
.notes details[open] summary svg:last-child {
  transform: rotate(180deg);
}
.notes svg {
  color: var(--amber);
  width: 14px;
}
.notes summary::-webkit-details-marker {
  display: none;
}
.messages {
  margin: 3px 0 3px 20px;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 9px;
  align-items: center;
  justify-content: center;
  color: var(--sub);
  overflow: auto;
  text-align: center;
  padding: 20px;
}
.empty strong {
  font-size: 15px;
  color: var(--fg);
}
.empty svg {
  width: 30px;
  height: 30px;
  stroke-width: 1.5;
}
.empty span {
  max-width: 440px;
  overflow-wrap: anywhere;
}
@container (max-width:740px) {
  .enhanced .counts {
    display: none;
  }
}
@container (max-width:600px) {
  .compact-labels {
    display: flex;
  }
  .labels {
    display: none;
  }
}
@container (max-width:540px) {
  .counts {
    display: none;
  }
  .graph-head .segments button {
    padding-inline: 7px;
  }
  .legend {
    gap: 10px;
    padding-inline: 11px;
  }
}
@container (max-width:480px) {
  .modes svg {
    display: none;
  }
  .graph-head {
    gap: 4px;
    padding-inline: 7px;
  }
  .graph-head .segments button {
    padding-inline: 5px;
  }
}
@media (max-height: 640px) {
  .catalog {
    padding: 10px 12px;
    gap: 6px;
  }
  .actions {
    padding: 6px 9px;
  }
  .privacy {
    padding: 0 12px 6px;
  }
}
</style>
