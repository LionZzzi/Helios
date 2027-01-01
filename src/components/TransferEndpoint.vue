<script setup lang="ts">
import { ChevronDown, LoaderCircle, Plus, RotateCw, PlugZap } from '@lucide/vue'
import type { TransferEndpoint } from '../transfer/endpoint'
import { hasProduction } from '../connections'
import { w } from '../work'
import Engine from './Engine.vue'
const props = defineProps<{ end: TransferEndpoint; target?: boolean }>()
const title = props.target ? '目标' : '源'
const emit = defineEmits<{ create: [] }>()
</script>
<template>
  <section :aria-label="title + '设置'">
    <div class="line heading">
      <Engine v-if="end.profile" :kind="end.profile.kind" />
      <strong>{{ title }}</strong>
      <span v-if="end.profile" class="sub">
        {{ end.profile.kind === 'mysql' ? 'MySQL' : 'PostgreSQL' }}
      </span>
      <span v-if="end.profile?.readOnly" :class="target ? 'danger' : 'sub'">只读</span>
      <span v-if="hasProduction(end.profile)" class="danger">生产保护</span>
      <LoaderCircle class="spin sub" v-if="end.loading" />
      <span class="grow" />
      <button v-if="end.online" class="icon sub" :title="'刷新' + title + '表列表'" @click="end.retry">
        <RotateCw />
      </button>
      <button class="icon sub" :title="'新建' + title + '连接'" @click="emit('create')"><Plus /></button>
    </div>
    <div class="line pick">
      <span class="select connection">
        <select
          :aria-label="title + '连接'"
          :value="end.id"
          @change="end.set({ id: ($event.target as HTMLSelectElement).value, database: '', schema: '' })"
        >
          <option v-if="!end.id" disabled value="">选择连接</option>
          <option v-for="p in w.profiles" :value="p.id" :key="p.id">
            {{ p.name }}{{ p.readOnly ? ' · 只读' : '' }}{{ w.online.has(p.id) ? '' : ' · 未连接' }}
          </option>
        </select>
        <ChevronDown />
      </span>
      <template v-if="end.online">
        <span class="select">
          <select :aria-label="title + '数据库'" v-model="end.database">
            <option v-for="db in end.databases" :key="db" :value="db">{{ db }}</option>
          </select>
          <ChevronDown />
        </span>
        <span class="select" v-if="end.profile?.kind === 'postgres'">
          <select :aria-label="title + '模式'" v-model="end.schema">
            <option v-for="s in end.schemas" :key="s" :value="s">{{ s }}</option>
          </select>
          <ChevronDown />
        </span>
      </template>
      <button
        class="btn"
        v-else-if="end.profile"
        :aria-label="'连接' + title + '数据库'"
        :disabled="w.busy.has(end.id)"
        @click="end.connect"
      >
        <LoaderCircle class="spin" v-if="w.busy.has(end.id)" />
        <PlugZap v-else />
        连接
      </button>
      <button v-else class="btn" @click="emit('create')">新建连接</button>
    </div>
    <div v-if="end.error" class="failure" role="alert">{{ end.error }}</div>
  </section>
</template>
<style scoped>
section {
  min-width: 0;
}
.heading {
  font-size: 12px;
  margin-bottom: 5px;
}
.heading strong {
  font-size: 13px;
}
.icon svg {
  width: 14px;
}
.select {
  min-width: 0;
  flex: 1;
}
.connection {
  flex: 1.35;
}
select {
  padding-right: 26px;
  text-overflow: ellipsis;
}
.select svg {
  width: 14px;
}
.failure {
  margin-top: 6px;
  max-height: 50px;
  overflow: auto;
}
</style>
