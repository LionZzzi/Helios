<script setup lang="ts">
import { ref, computed } from 'vue'
import { X, Search, FileText, Trash2, Clock3, Copy, Settings2 } from '@lucide/vue'
import { w, ask, copy, newQuery, profileFor, openSnippet, openSettings, updatePreferences } from '../work'
import { prefs } from '../preferences'
const filter = ref('')
const date = ref('')
const target = ref('')
const logs = computed(() =>
  w.history.filter(
    (h) => (!date.value || date.value === h.date) && (!target.value || target.value === h.id) && match(h),
  ),
)
const history = computed(() => w.panel === 'history')
const match = (s: { title: string; sql: string }) =>
  (s.title + s.sql).toLowerCase().includes(filter.value.trim().toLowerCase())
const saved = computed(() => w.library.filter(match))
async function remove(key: string) {
  if (await ask('删除收藏？', '此操作只会移除 SQL 库中的这条收藏。', '删除', undefined, true))
    w.library = w.library.filter((s) => s.key !== key)
}
</script>
<template>
  <aside class="library">
    <div class="bar side-head">
      <strong>{{ history ? '执行历史' : 'SQL 库' }}</strong>
      <span class="grow" />
      <button v-if="history" class="icon" title="历史与恢复设置" @click="openSettings('keepHistory')">
        <Settings2 />
      </button>
      <button v-if="history && w.history.length" class="icon" title="清空历史" @click="w.history = []">
        <Trash2 />
      </button>
      <button class="icon" title="关闭侧栏" @click="w.panel = ''"><X /></button>
    </div>
    <div class="search">
      <Search />
      <input v-model="filter" placeholder="搜索…" aria-label="搜索 SQL" />
    </div>
    <div v-if="history" class="history-preferences">
      <div class="line">
        <select aria-label="筛选连接" v-model="target">
          <option value="">所有连接</option>
          <option v-for="p in w.profiles" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <input type="date" v-model="date" aria-label="执行日期" />
      </div>
      <label
        class="remember"
        :title="'本机保留最近 ' + prefs.historyLimit + ' 次执行记录。关闭后移除本机历史，仅保留本次会话。'"
      >
        <input
          type="checkbox"
          :checked="prefs.keepHistory"
          @change="updatePreferences({ keepHistory: !prefs.keepHistory })"
        />
        在本机保留历史
        <span class="grow" />
        {{ logs.length }} 条
      </label>
      <label class="remember" title="仅保存 SQL 和目标信息，关闭后删除本机草稿快照。">
        <input
          type="checkbox"
          :checked="prefs.keepDrafts"
          @change="updatePreferences({ keepDrafts: !prefs.keepDrafts })"
        />
        重启时恢复标签和 SQL 草稿
      </label>
    </div>
    <div class="scroll">
      <template v-if="history">
        <div
          class="hist"
          v-for="h in logs"
          :key="h.key"
          :title="h.error || h.sql"
          @click="newQuery(h.sql, h.id, h.db, h.schema ?? '')"
        >
          <div class="line">
            <Clock3 />
            {{ h.date }} {{ h.time }}
            <span class="grow" />
            <span :class="h.error ? 'danger' : 'green'">{{ h.error ? '失败' : h.ms + ' ms' }}</span>
            <button title="复制 SQL" class="icon" @click.stop="copy(h.sql)"><Copy /></button>
          </div>
          <code>{{ h.sql }}</code>
          <small>{{ h.title }}</small>
        </div>
        <p v-if="!logs.length" class="tree-empty">暂无匹配的执行记录</p>
      </template>
      <template v-else>
        <div class="section">我的收藏</div>
        <div v-for="s in saved" :key="s.key" class="file saved" :title="s.sql" @click="openSnippet(s)">
          <FileText class="blue" />
          <span class="name">{{ s.title }}.sql</span>
          <span class="grow" />
          <small class="name">{{ profileFor(s.id)?.name }}</small>
          <button class="icon" title="删除收藏" @click.stop="remove(s.key)"><Trash2 /></button>
        </div>
        <div class="tree-empty" v-if="!saved.length">
          {{ filter ? '没有匹配的收藏' : '在查询页按 ⌘S 收藏 SQL' }}
        </div>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.history-preferences {
  padding: 3px 9px 9px;
  border-bottom: 1px solid var(--line);
}
.history-preferences select,
.history-preferences .line input {
  height: 27px;
  font-size: 11px;
  padding: 0 4px;
  appearance: auto;
  flex: 1;
  min-width: 0;
}
.history-preferences label {
  margin-top: 9px;
}
</style>
