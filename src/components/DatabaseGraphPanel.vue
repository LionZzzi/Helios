<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronsLeft, Database, RefreshCw, ScanSearch, Search, Square } from '@lucide/vue'
import type { useDatabaseGraph } from '../lineage/useDatabaseGraph'
import type { FieldGraph, FieldRow } from '../lineage/fields'
import { objectName } from '../lineage/model'

const props = defineProps<{
  scan: ReturnType<typeof useDatabaseGraph>
  graph?: FieldGraph
  selected: string
  fieldMode: boolean
}>()
const arrange = defineModel<boolean>('arrange', { required: true })
const emit = defineEmits<{ pick: [id: string, row?: FieldRow]; collapse: []; manage: [] }>()
const query = ref('')
const limit = ref(80)
const summary = computed(() => props.scan.summary)
watch(summary, () => {
  query.value = ''
  limit.value = 80
})
const results = computed(() => {
  const q = query.value.trim().toLowerCase()
  const out: { id: string; name: string; type: string; row?: FieldRow }[] = []
  for (const n of summary.value?.graph.nodes ?? []) {
    const name = objectName(n)
    const type = n.materialized
      ? '物化视图'
      : n.kind === 'view'
        ? '视图'
        : n.kind === 'procedure'
          ? '过程'
          : '表'
    if (!q || (name + ' ' + (n.metadata?.comment ?? '')).toLowerCase().includes(q))
      out.push({ id: n.id, name, type })
    if (!q || !props.graph) continue
    for (const row of props.graph.rows.get(n.id) ?? []) {
      const label = props.graph.label(row)
      if ((label + ' ' + (row.comment?.text ?? '')).toLowerCase().includes(q))
        out.push({ id: n.id, name: label, type: '字段', row })
    }
  }
  return out
})
</script>

<template>
  <aside class="graph-panel" aria-label="图谱设置">
    <div class="bar side-head">
      <Database class="blue" />
      <strong>数据库范围</strong>
      <span class="grow" />
      <button class="icon" title="收起图谱设置" @click="emit('collapse')"><ChevronsLeft /></button>
    </div>
    <div class="head">
      <div v-if="!scan.available.length" class="sub">暂无活动连接</div>
      <template v-else>
        <label class="target">
          连接
          <span class="select">
            <select
              aria-label="图谱连接"
              :value="scan.connection"
              @change="scan.setConnection(($event.target as HTMLSelectElement).value)"
            >
              <option v-for="p in scan.available" :key="p.id" :value="p.id">
                {{ p.name }} · {{ p.kind === 'mysql' ? 'MySQL' : 'PostgreSQL' }}
              </option>
            </select>
            <ChevronDown />
          </span>
        </label>
        <label class="target">
          数据库
          <span class="select">
            <select
              aria-label="图谱数据库"
              :value="scan.database"
              @change="scan.database = ($event.target as HTMLSelectElement).value"
            >
              <option v-if="!scan.databases.length" value="">没有可用数据库</option>
              <option v-for="db in scan.databases" :key="db" :value="db">{{ db }}</option>
            </select>
            <ChevronDown />
          </span>
        </label>
        <button v-if="scan.progress" class="btn action" @click="scan.cancel">
          <Square />
          取消扫描
        </button>
        <button
          v-else
          class="btn action"
          :class="{ primary: !summary }"
          :disabled="!scan.ready"
          @click="scan.start"
        >
          <RefreshCw v-if="summary || scan.error" />
          <ScanSearch v-else />
          {{ scan.error ? '重新扫描' : summary ? '刷新图谱' : '全库血缘扫描' }}
        </button>
        <div v-if="scan.progress" class="progress" role="status">
          <div class="line">
            <span class="name grow">{{ scan.progress.stage }}</span>
            <small v-if="scan.progress.total">
              {{ scan.progress.current }} / {{ scan.progress.total }}
            </small>
          </div>
          <progress
            :value="scan.progress.total ? scan.progress.current : undefined"
            :max="scan.progress.total || 1"
          />
        </div>
        <span class="danger" v-if="scan.error && summary" role="alert">
          {{ scan.error }}，仍显示上次扫描结果。
        </span>
        <small v-if="!summary && !scan.progress">只读系统目录和定义，不执行 SQL 脚本，不保存图谱。</small>
      </template>
      <template v-if="summary">
        <div class="line counts" role="status">
          <strong>扫描完成</strong>
          <small class="grow">{{ scan.updated }}</small>
          <small>{{ summary.graph.edges.length }} 条对象关系</small>
        </div>
        <p>
          {{ summary.views }} 个视图 · {{ summary.procedures }} 个存储过程 · {{ summary.tables }} 张关联表
        </p>
        <small v-if="summary.views">已核对 {{ summary.mapped }} 个视图的字段映射</small>
        <small v-if="summary.procedures">已识别 {{ summary.connectedProcedures }} 个过程的读写关系</small>
      </template>
    </div>
    <div class="filters" v-if="graph">
      <div v-if="fieldMode" class="line sort">
        <small>画布字段顺序</small>
        <span class="grow" />
        <div class="segments" role="group" aria-label="画布字段顺序">
          <button :aria-pressed="arrange" :class="{ on: arrange }" @click="arrange = true">减少交叉</button>
          <button :aria-pressed="!arrange" :class="{ on: !arrange }" @click="arrange = false">
            原始顺序
          </button>
        </div>
      </div>
      <label class="search">
        <Search />
        <input
          type="search"
          v-model="query"
          aria-label="搜索图谱对象和字段"
          placeholder="搜索对象、字段或备注"
          @input="limit = 80"
        />
      </label>
    </div>
    <div class="items" v-if="graph">
      <button
        v-for="(r, i) of results.slice(0, limit)"
        :key="i"
        :aria-label="'图谱定位 ' + r.name"
        :class="{ active: r.id === selected }"
        @click="emit('pick', r.id, r.row)"
      >
        <small>{{ r.type }}</small>
        <span>{{ r.name }}</span>
      </button>
      <p v-if="!results.length">没有匹配项</p>
      <button v-if="results.length > limit" class="link" @click="limit += 80">显示更多</button>
    </div>
    <button class="link manage" @click="emit('manage')">管理连接</button>
  </aside>
</template>
<style scoped>
.graph-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: auto;
  background: var(--surface);
  font-size: 13px;
}
.bar {
  gap: 6px;
  min-height: 43px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
}
.head,
.filters {
  padding: 14px;
  overflow-wrap: anywhere;
}
.head {
  border-bottom: 1px solid var(--line);
}
.target {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  align-items: center;
  gap: 5px;
  color: var(--sub);
  font-size: 12px;
  margin: 0 0 9px;
}
select {
  padding-right: 28px;
  text-overflow: ellipsis;
  color: var(--fg);
}
.select svg {
  width: 14px;
}
.action {
  width: 100%;
  margin: 12px 0 6px;
}
.progress {
  margin-top: 8px;
  font-size: 12px;
}
progress {
  width: 100%;
  height: 6px;
  accent-color: var(--blue);
}
.counts {
  margin: 8px 0;
}
p,
small {
  font-size: 12px;
  color: var(--sub);
  line-height: 1.6;
  margin: 0;
}
.head > small {
  display: block;
}
.sort {
  gap: 3px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.sort button {
  font-size: 12px;
  padding: 4px 8px;
}
.search {
  margin: 0;
  border-color: var(--strong);
  border-radius: 7px;
  height: 32px;
}
.items {
  overflow: auto;
  flex: 1;
  min-height: 95px;
  padding: 0 7px 12px;
}
.items button {
  width: 100%;
  gap: 9px;
  padding: 8px;
  white-space: normal;
  justify-content: flex-start;
  text-align: left;
  border-radius: 6px;
  font-size: 12px;
}
.items small {
  flex: none;
}
.items span {
  overflow-wrap: anywhere;
  font-family: var(--mono);
}
.items .active {
  color: var(--blue);
  background: var(--select);
}
.manage {
  align-self: flex-start;
  margin: auto 10px 12px;
  flex: none;
}
</style>
