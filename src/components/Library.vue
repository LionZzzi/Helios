<script setup lang="ts">
import { ref, computed } from 'vue'
import { X, Search, FileText, FolderOpen, Trash2, Clock3, Copy, ChevronRight } from '@lucide/vue'
import { w, ask, copy, newQuery, profileFor, openSnippet } from '../work'
import { examples, demoId, demoName } from '../types'
const filter = ref('')
const collapsed = ref(false)
const history = computed(() => w.panel === 'history')
const match = (s: { title: string; sql: string }) =>
  (s.title + s.sql).toLowerCase().includes(filter.value.trim().toLowerCase())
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
      <button v-if="history && w.history.length" class="icon" title="清空历史" @click="w.history = []">
        <Trash2 />
      </button>
      <button class="icon" title="关闭侧栏" @click="w.panel = ''"><X /></button>
    </div>
    <div class="search">
      <Search />
      <input v-model="filter" placeholder="搜索…" aria-label="搜索 SQL" />
    </div>
    <div class="scroll">
      <template v-if="history">
        <div
          class="hist"
          v-for="h in w.history.filter(match)"
          :key="h.key"
          :title="h.error || h.sql"
          @click="newQuery(h.sql, h.id, h.db, false, h.schema ?? '')"
        >
          <div class="line">
            <Clock3 />
            {{ h.time }}
            <span class="grow" />
            <span :class="h.error ? 'danger' : 'green'">{{ h.error ? '失败' : h.ms + ' ms' }}</span>
            <button title="复制 SQL" class="icon" @click.stop="copy(h.sql)"><Copy /></button>
          </div>
          <code>{{ h.sql }}</code>
          <small>{{ h.title }}</small>
        </div>
        <p v-if="!w.history.filter(match).length" class="tree-empty">本次会话暂无匹配的执行记录</p>
      </template>
      <template v-else>
        <template v-if="w.online.has(demoId)">
          <button class="folder" @click="collapsed = !collapsed">
            <ChevronRight class="chev" :class="{ rotated: !collapsed }" />
            <FolderOpen class="amber" />
            示例查询
            <small>({{ examples.length }})</small>
          </button>
          <template v-if="!collapsed">
            <button
              v-for="s in examples.filter(match)"
              :key="s.title"
              class="file"
              :title="s.sql"
              @click="newQuery(s.sql, demoId, demoName)"
            >
              <FileText class="blue" />
              {{ s.title }}.sql
            </button>
          </template>
        </template>
        <div class="section">我的收藏</div>
        <div
          v-for="s in w.library.filter(match)"
          :key="s.key"
          class="file saved"
          :title="s.sql"
          @click="openSnippet(s)"
        >
          <FileText class="blue" />
          <span class="name">{{ s.title }}.sql</span>
          <span class="grow" />
          <small class="name">{{ profileFor(s.id)?.name }}</small>
          <button class="icon" title="删除收藏" @click.stop="remove(s.key)"><Trash2 /></button>
        </div>
        <div class="tree-empty" v-if="!w.library.filter(match).length">
          {{ filter ? '没有匹配的收藏' : '在查询页按 ⌘S 收藏 SQL' }}
        </div>
      </template>
    </div>
  </aside>
</template>
