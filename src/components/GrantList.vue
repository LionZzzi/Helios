<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { CodeXml, Copy, Info, LoaderCircle, Search, Table2, X } from '@lucide/vue'
import { message, run } from '../api'
import { grantRows } from '../grants'
import type { Account } from '../types'
import { copy } from '../work'

const props = defineProps<{ id: string; db: string; pg: boolean; account: Account }>()
const lines = shallowRef<string[]>([])
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const raw = ref(false)
const filter = ref('')
const limit = ref(100)
const rows = computed(() => grantRows(lines.value, props.pg))
const visible = computed(() => {
  const term = filter.value.trim().toLowerCase()
  if (!term) return rows.value
  return rows.value.filter(({ scope, object, privileges }) =>
    [scope, object, ...privileges].some((s) => s.toLowerCase().includes(term)),
  )
})
const original = computed(() => lines.value.join('\n'))
watch(filter, () => (limit.value = 100))
watch(
  [() => props.account, () => props.db, retry],
  async ([[name, host], db], _, cleanup) => {
    let stale = false
    cleanup(() => (stale = true))
    loading.value = true
    error.value = ''
    lines.value = []
    limit.value = 100
    try {
      const result = await run<string[][]>(props.id, db, { action: 'grants', name, host })
      if (!stale) lines.value = result.map(([text]) => text)
    } catch (e) {
      if (!stale) error.value = message(e)
    } finally {
      if (!stale) loading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <section class="grants" aria-label="授权明细">
    <div class="line grant-tools">
      <strong>授权明细</strong>
      <span v-if="!loading && !error && !raw" class="sub">{{ visible.length }} 项</span>
      <span class="grow" />
      <div v-if="!raw" class="search">
        <Search />
        <input
          v-model="filter"
          aria-label="筛选授权"
          placeholder="搜索对象或权限"
          @keydown.esc.prevent="filter = ''"
        />
        <button v-if="filter" class="icon" title="清空授权筛选" @click="filter = ''"><X /></button>
      </div>
      <button :disabled="!original" :title="raw ? '查看表格' : '查看原文'" @click="raw = !raw">
        <Table2 v-if="raw" />
        <CodeXml v-else />
        {{ raw ? '表格' : '原文' }}
      </button>
      <button title="复制授权" aria-label="复制授权" :disabled="!original" @click="copy(original)">
        <Copy />
      </button>
    </div>
    <div v-if="loading" class="center sub" role="status">
      <LoaderCircle class="spin" />
      正在读取授权…
    </div>
    <div v-else-if="error" class="center danger" role="alert">
      {{ error }}
      <button class="link" @click="retry++">重试</button>
    </div>
    <div v-else-if="!lines.length" class="center sub">没有可见的直接授权</div>
    <pre v-else-if="raw" class="grant-scroll" aria-label="授权原文">{{ original }}</pre>
    <div v-else-if="!visible.length" class="center sub">
      没有匹配的授权
      <button class="link" @click="filter = ''">清空筛选</button>
    </div>
    <div v-else class="grant-scroll" :key="filter">
      <table aria-label="直接授权">
        <thead>
          <tr>
            <th>范围</th>
            <th>对象</th>
            <th>权限</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in visible.slice(0, limit)" :key="i">
            <td class="sub">{{ row.scope }}</td>
            <td :colspan="row.privileges.length ? 1 : 2">
              <code>{{ row.object }}</code>
            </td>
            <td v-if="row.privileges.length">
              <div class="line privileges">
                <code v-for="op in row.privileges" :key="op">{{ op }}</code>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <button v-if="visible.length > limit" class="link" @click="limit += 100">加载更多授权…</button>
    </div>
    <div class="line sub scope-note">
      <Info />
      {{
        pg
          ? '仅显示所属角色和当前库的直接授权，不含继承或 PUBLIC 权限。'
          : '显示服务器返回的直接授权，范围可能跨库。'
      }}
    </div>
  </section>
</template>

<style scoped>
.grants {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 145px;
  gap: 9px;
}
.grant-tools {
  gap: 5px;
  font-size: 12px;
}
.grant-tools strong {
  font-size: 13px;
  white-space: nowrap;
}
.grant-tools .search {
  margin: 0;
  min-width: 64px;
  flex: 0 1 190px;
}
.search .icon {
  width: 16px;
}
.grants svg {
  width: 14px;
  height: 14px;
}
.grant-scroll,
.grants .center {
  overflow: auto;
  min-height: 0;
  flex: 1;
  border: 1px solid var(--line);
  border-radius: 7px;
  user-select: text;
  -webkit-user-select: text;
  overflow-wrap: anywhere;
  font-size: 12px;
}
pre,
.grants .center {
  margin: 0;
  padding: 12px;
  white-space: pre-wrap;
  line-height: 1.7;
}
table {
  width: 100%;
  table-layout: fixed;
}
td,
th {
  text-align: left;
  border-bottom: 1px solid var(--line);
  padding: 8px 12px;
}
th {
  background: var(--chrome);
  position: sticky;
  top: 0;
  font-weight: 500;
  color: var(--sub);
}
th:first-child {
  width: 90px;
}
th:nth-child(2) {
  width: 40%;
}
tbody tr:hover {
  background: var(--stripe);
}
.privileges {
  flex-wrap: wrap;
  gap: 4px;
}
.privileges code {
  color: var(--blue);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 11px;
  font-weight: 500;
}
.scope-note {
  font-size: 12px;
}
@container (max-width: 680px) {
  td,
  th {
    padding: 6px;
  }
  th:first-child {
    width: 74px;
  }
  th:nth-child(2) {
    width: 36%;
  }
  .grant-tools .sub {
    display: none;
  }
  .scope-note {
    font-size: 11px;
  }
}
</style>
