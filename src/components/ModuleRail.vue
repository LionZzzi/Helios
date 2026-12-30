<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Activity, Captions, CaptionsOff, Database, Network } from '@lucide/vue'
import { w } from '../work'

const labelAction = computed(() => (w.moduleLabels ? '隐藏模块名称' : '显示模块名称'))
const database = ref<HTMLButtonElement>()
function openDatabase() {
  if (w.module === 'database') w.sidebar = !w.sidebar
  else w.module = 'database'
}
watch(
  () => w.sidebar,
  (visible) => {
    if (!visible && document.getElementById('connections')?.contains(document.activeElement)) {
      database.value?.focus()
    }
  },
)
</script>

<template>
  <nav class="module-rail" :class="{ compact: !w.moduleLabels }" aria-label="主模块">
    <button
      ref="database"
      type="button"
      class="module"
      aria-label="数据库连接"
      :aria-current="w.module === 'database' ? 'page' : undefined"
      :aria-expanded="w.module === 'database' && w.sidebar"
      aria-controls="connections"
      aria-keyshortcuts="Meta+B Control+B"
      :title="
        w.module !== 'database'
          ? '返回数据库连接'
          : w.sidebar
            ? '数据库连接 · 收起面板 (⌘B)'
            : '数据库连接 · 展开面板 (⌘B)'
      "
      @click="openDatabase"
    >
      <Database aria-hidden="true" />
      <span>数据库连接</span>
    </button>
    <button
      type="button"
      class="module"
      aria-label="血缘分析"
      title="血缘分析"
      :aria-current="w.module === 'lineage' ? 'page' : undefined"
      @click="w.module = 'lineage'"
    >
      <Network aria-hidden="true" />
      <span>血缘分析</span>
    </button>
    <button type="button" class="module" aria-label="监控" title="监控 · 规划中" disabled>
      <Activity aria-hidden="true" />
      <span>监控</span>
    </button>
    <button
      type="button"
      class="labels"
      :aria-label="labelAction"
      :title="labelAction"
      @click="w.moduleLabels = !w.moduleLabels"
    >
      <CaptionsOff v-if="w.moduleLabels" aria-hidden="true" />
      <Captions v-else aria-hidden="true" />
    </button>
  </nav>
</template>

<style scoped>
.module-rail {
  display: flex;
  flex: none;
  flex-direction: column;
  width: var(--rail-width);
  gap: 4px;
}
.module {
  flex-direction: column;
  gap: 4px;
  overflow: hidden;
  padding: 8px 0;
  border-radius: 8px;
  font-size: 11px;
  line-height: 14px;
  font-weight: 500;
}
.module span {
  height: 14px;
}
.compact .module {
  gap: 0;
  padding-block: 11px;
}
.compact .module span {
  height: 0;
  opacity: 0;
  visibility: hidden;
}
@media (prefers-reduced-motion: no-preference) {
  .module {
    transition:
      gap var(--panel-motion),
      padding-block var(--panel-motion);
  }
  .module span {
    transition:
      height var(--panel-motion),
      opacity var(--fold-motion),
      visibility var(--fold-motion);
  }
}
.module svg {
  width: 18px;
  height: 18px;
}
.module[aria-current] {
  color: color-mix(in srgb, var(--blue) 86%, var(--fg));
  background-color: color-mix(in srgb, var(--blue) 11%, transparent);
  font-weight: 600;
}
.module[aria-current]:hover {
  background-color: color-mix(in srgb, var(--blue) 16%, transparent);
}
.module[aria-current]:active {
  background-color: color-mix(in srgb, var(--blue) 22%, transparent);
}
.module:disabled {
  color: var(--sub);
  opacity: 0.85;
}
.labels {
  align-self: center;
  margin-top: auto;
  width: 34px;
  height: 32px;
  border-radius: 7px;
  color: var(--sub);
}
.labels:hover {
  color: var(--fg);
}
.labels svg {
  width: 18px;
  height: 18px;
}
</style>
