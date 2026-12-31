<script setup lang="ts">
import { computed, ref } from 'vue'
import { Timer } from '@lucide/vue'
import type { Kind } from '../types'
import Modal from './Modal.vue'

const props = defineProps<{
  kind: Kind
  version?: string
  source: string
  target: string
  production: boolean
  manual: boolean
}>()
defineEmits<{ close: []; confirm: [sql: string] }>()
const buffers = ref(true)
const timing = ref(true)
const postgres = props.kind === 'postgres'
const version = props.version ?? ''
const [major, minor, patch] = version.split(/[.-]/).map(Number)
const olderMySQL = major === 8 && minor === 0
const unsupported =
  !postgres && (/mariadb/i.test(version) || (major > 0 && major < 8) || (olderMySQL && patch < 18))
// MySQL 8.0.18–20 only support the implicit TREE format.
const statement = computed(() => {
  const prefix = postgres
    ? 'EXPLAIN (ANALYZE, BUFFERS ' +
      (buffers.value ? 'TRUE' : 'FALSE') +
      ', TIMING ' +
      (timing.value ? 'TRUE' : 'FALSE') +
      ', FORMAT JSON)'
    : 'EXPLAIN ANALYZE' + (olderMySQL && patch < 21 ? '' : ' FORMAT=TREE')
  return prefix + ' ' + props.source
})
</script>

<template>
  <Modal
    :title="production ? '确认生产环境实测' : '实测执行计划 · ANALYZE'"
    :width="460"
    @close="$emit('close')"
  >
    <div class="target">
      <span class="sub">目标库</span>
      <strong :class="{ danger: production }">{{ target }}</strong>
    </div>
    <p v-if="unsupported" class="detail">
      当前服务器 {{ version }} 不支持 MySQL 的 EXPLAIN ANALYZE。可使用预估计划，或连接 MySQL 8.0.18
      及以上版本。
    </p>
    <template v-else>
      <div role="alert" aria-label="警告" class="warning" :class="{ critical: production }">
        <span class="mark" aria-hidden="true">!!!</span>
        <div>
          <strong>ANALYZE 会实际执行一次查询</strong>
          <p>查询将在独立只读事务中运行，可能增加数据库负载。</p>
          <p v-if="manual">本次实测看不到当前手动事务中未提交的更改。</p>
        </div>
      </div>
      <div v-if="postgres" class="options">
        <label class="remember">
          <input v-model="buffers" type="checkbox" />
          BUFFERS · 缓冲区统计
        </label>
        <label class="remember">
          <input v-model="timing" type="checkbox" />
          TIMING · 节点计时
        </label>
      </div>
      <span v-if="postgres && !timing" class="sub">仍会记录整条语句的执行时间和节点实际行数。</span>
      <span v-else-if="!postgres" class="sub">MySQL 会返回节点耗时和实际行数，不提供 BUFFERS 统计。</span>
    </template>
    <footer>
      <button class="btn" autofocus @click="$emit('close')">取消</button>
      <button
        v-if="!unsupported"
        class="btn"
        :class="production ? 'destructive' : 'primary'"
        @click="$emit('confirm', statement)"
      >
        <Timer />
        {{ production ? '确认生产实测' : '确认实测' }}
      </button>
    </footer>
  </Modal>
</template>

<style scoped>
.target {
  display: flex;
  align-items: baseline;
  gap: 10px;
  overflow-wrap: anywhere;
}
.target .sub {
  flex: none;
}
.warning {
  --accent: var(--amber);
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 14px 0;
  padding: 12px;
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: 8px;
}
.warning.critical {
  --accent: var(--red);
}
.mark {
  flex: none;
  font-size: 24px;
  font-weight: 800;
  line-height: 1;
  letter-spacing: 1px;
  color: color-mix(in srgb, var(--accent) 80%, var(--fg));
}
.warning p {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.55;
}
.options {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  margin-bottom: 12px;
}
.options label {
  color: var(--fg);
}
.sub {
  font-size: 12px;
}
</style>
