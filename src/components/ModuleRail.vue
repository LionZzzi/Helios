<script setup lang="ts">
import { ref, watch } from 'vue'
import { Activity, Database, Network, Waypoints } from '@lucide/vue'
import { w, sidebarOpen, toggleSidebar } from '../work'
import { prefs, shortcutTitle } from '../preferences'
import { ariaShortcut } from '../shortcuts'

const database = ref<HTMLButtonElement>()
function openDatabase() {
  if (w.module === 'database') toggleSidebar()
  else w.module = 'database'
}
watch(sidebarOpen, (visible) => {
  if (!visible && document.getElementById('connections')?.contains(document.activeElement)) {
    database.value?.focus()
  }
})
</script>

<template>
  <nav class="module-rail" aria-label="主模块">
    <button
      ref="database"
      type="button"
      class="module"
      aria-label="数据库连接"
      :aria-current="w.module === 'database' ? 'page' : undefined"
      :aria-expanded="w.module === 'database' && sidebarOpen"
      aria-controls="connections"
      :aria-keyshortcuts="ariaShortcut(prefs.sidebarKey)"
      :title="
        w.module !== 'database'
          ? '返回数据库连接'
          : sidebarOpen
            ? shortcutTitle('sidebarKey', '数据库连接 · 收起面板')
            : shortcutTitle('sidebarKey', '数据库连接 · 展开面板')
      "
      @click="openDatabase"
    >
      <Database aria-hidden="true" />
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
    </button>
    <button
      type="button"
      class="module"
      aria-label="血缘图谱"
      title="血缘图谱"
      :aria-current="w.module === 'graph' ? 'page' : undefined"
      @click="w.module = 'graph'"
    >
      <Waypoints aria-hidden="true" />
    </button>
    <button type="button" class="module" aria-label="监控" title="监控 · 规划中" disabled>
      <Activity aria-hidden="true" />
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
  padding: 11px 0;
  border-radius: 8px;
}
.module svg {
  width: 18px;
  height: 18px;
}
.module[aria-current] {
  color: color-mix(in srgb, var(--blue) 86%, var(--fg));
  background-color: color-mix(in srgb, var(--blue) 11%, transparent);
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
</style>
