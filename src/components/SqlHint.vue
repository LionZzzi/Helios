<script setup lang="ts">
import { ArrowUpRight, CircleAlert, Columns2, Table2, WandSparkles } from '@lucide/vue'
import type { Insight } from '../sql/inspection'
defineProps<{ item: Insight }>()
defineEmits<{ jump: []; fix: [value: string] }>()
</script>

<template>
  <div class="sql-hint" :class="item.issue" @mousedown.prevent>
    <div class="heading">
      <CircleAlert v-if="item.issue" />
      <Table2 v-else-if="item.definition && 'table' in item.definition && !item.definition.column" />
      <Columns2 v-else />
      <strong>{{ item.title }}</strong>
    </div>
    <div class="info" v-if="item.detail">{{ item.detail }}</div>
    <div class="note" v-if="item.note">{{ item.note }}</div>
    <footer v-if="item.definition || item.fixes?.length">
      <button v-if="item.definition" @click="$emit('jump')">
        <ArrowUpRight />
        跳转定义
        <kbd>F12</kbd>
      </button>
      <button v-for="fix in item.fixes" :key="fix" @click="$emit('fix', fix)">
        <WandSparkles />
        改为
        <code>{{ fix }}</code>
      </button>
    </footer>
  </div>
</template>

<style scoped>
.sql-hint {
  max-width: min(360px, 75vw);
  padding: 10px 12px;
  font:
    12px/1.5 -apple-system,
    BlinkMacSystemFont,
    'PingFang SC',
    sans-serif;
  overflow-wrap: anywhere;
  color: var(--fg);
  white-space: normal;
}
.heading,
button {
  display: flex;
  align-items: center;
  gap: 7px;
}
.heading svg,
button {
  color: var(--blue);
}
.warning .heading svg {
  color: var(--amber);
}
.error .heading svg {
  color: var(--red);
}
strong,
code {
  font-family: var(--mono);
  font-size: 12px;
}
svg {
  width: 14px;
  height: 14px;
  flex: none;
}
.info,
.note {
  margin-top: 4px;
  padding-left: 21px;
}
.info {
  color: var(--sub);
}
.note {
  overflow: auto;
  max-height: 90px;
  white-space: pre-wrap;
}
footer {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-top: 1px solid var(--line);
  margin: 8px -12px -6px;
  padding: 4px 6px 0;
}
button {
  font-size: 12px;
  min-height: 24px;
  padding: 3px 6px;
  white-space: normal;
  text-align: left;
}
button:hover {
  background: var(--hover);
}
kbd {
  font: 11px var(--mono);
  color: var(--sub);
}
</style>
