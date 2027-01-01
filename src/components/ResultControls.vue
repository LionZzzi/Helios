<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDownToLine, ChevronsDown, Hash, LoaderCircle, Square, Settings2 } from '@lucide/vue'
import type { Result } from '../queryResults'
import { openSettings, updatePreferences } from '../work'
import { batchSizes, prefs } from '../preferences'
import Modal from './Modal.vue'

const props = defineProps<{ batch: NonNullable<Result['batch']>; ms?: number }>()
const draft = ref<number>()
const size = computed({
  get: () => props.batch.batchSize ?? prefs.queryBatchSize,
  set: (value: number) => {
    if (props.batch.batchSize !== undefined) props.batch.batchSize = value
    else updatePreferences({ queryBatchSize: value })
  },
})
const autoFetch = computed({
  get: () => prefs.queryAutoFetch,
  set: (value: boolean) => updatePreferences({ queryAutoFetch: value }),
})
function applySize(scope: 'once' | 'global' | 'inherit') {
  if (scope === 'global' && !updatePreferences({ queryBatchSize: draft.value! })) return
  props.batch.batchSize = scope === 'once' ? draft.value : undefined
  draft.value = undefined
}
function showDefaults() {
  draft.value = undefined
  openSettings('queryBatchSize')
}
const format = new Intl.NumberFormat('zh-CN')
const percent = computed(() => {
  const { loaded, total } = props.batch
  return total && total > loaded ? Math.floor((loaded / total) * 100) : undefined
})
</script>

<template>
  <span
    class="result-count"
    :title="
      batch.stopped ||
      (batch.total != null && !batch.complete
        ? '独立统计的总行数可能随数据变化，读取完成后以实际行数为准'
        : '')
    "
  >
    {{ batch.complete ? '共' : '已加载' }} {{ format.format(batch.loaded) }}
    <template v-if="!batch.complete && batch.total != null && batch.total > batch.loaded">
      / {{ format.format(batch.total) }}
    </template>
    行
    <template v-if="!batch.complete && batch.total != null && batch.total <= batch.loaded">
      · 上次统计 {{ format.format(batch.total) }} 行
    </template>
  </span>
  <span v-if="batch.stopped" class="amber" :title="batch.stopped">
    {{ batch.stopped.includes('空闲') ? '空闲超时' : '已停止获取' }}
  </span>
  <span v-else-if="batch.complete" class="green">已全部加载</span>
  <span v-if="!batch.fetching" class="result-time">{{ (ms ?? 0) + batch.elapsed }} ms</span>
  <template v-else>
    <LoaderCircle class="spin blue" />
    <span>{{ batch.all ? '正在获取全部' : '正在获取' }}</span>
    <template v-if="batch.all && percent !== undefined">
      <progress aria-label="获取进度" :value="batch.loaded" :max="batch.total" />
      <span>{{ percent }}%</span>
    </template>
  </template>
  <span class="grow" />
  <template v-if="!batch.fetching">
    <select
      v-model.number="size"
      aria-label="每批行数"
      :title="(batch.batchSize ? '仅本次查询' : '所有查询') + ' · 下次获取生效'"
    >
      <option v-for="n in batchSizes" :key="n" :value="n">{{ n }} / 批</option>
    </select>
    <button class="icon" title="查询批次设置" :class="{ blue: batch.batchSize }" @click="draft = size">
      <Settings2 />
    </button>
    <Teleport to="body">
      <Modal v-if="draft" title="查询批次设置" @close="draft = undefined">
        <p class="detail">
          当前 {{ size }} 行 / 批 · 全局默认 {{ prefs.queryBatchSize }} 行 / 批。下次获取时生效。
        </p>
        <select v-model.number="draft" aria-label="目标批次大小">
          <option v-for="n in batchSizes" :key="n" :value="n">{{ n }} 行 / 批</option>
        </select>
        <button class="link" @click="showDefaults">修改全局设置</button>
        <footer>
          <button v-if="batch.batchSize" class="link" @click="applySize('inherit')">使用全局默认值</button>
          <button class="btn" @click="applySize('once')">仅本次</button>
          <button class="btn primary" @click="applySize('global')">设为默认</button>
        </footer>
      </Modal>
    </Teleport>
    <label class="auto-fetch" title="所有查询 · 滚动接近底部时获取下一批">
      <input v-model="autoFetch" type="checkbox" />
      自动加载
    </label>
    <template v-if="!batch.complete && !batch.stopped">
      <button title="获取下一批" @click="batch.fetch()">
        <ArrowDownToLine />
        获取下一批
      </button>
      <button title="获取全部" @click="batch.fetch(true)">
        <ChevronsDown />
        获取全部
      </button>
    </template>
  </template>
  <template v-if="!batch.complete">
    <button v-if="batch.countTask" title="取消计算总行数" @click="batch.cancelCount">
      <LoaderCircle class="spin" />
      取消统计
    </button>
    <button
      v-else-if="batch.canCount && !batch.fetching"
      title="在独立只读连接中执行 COUNT 查询"
      @click="batch.count"
    >
      <Hash />
      {{ batch.total == null ? '计算总行数' : '重新计算' }}
    </button>
    <button
      v-if="!batch.stopped"
      class="stop"
      :class="{ icon: !batch.fetching }"
      title="停止获取"
      aria-label="停止获取"
      @click="batch.stop"
    >
      <Square />
      <template v-if="batch.fetching">停止获取</template>
    </button>
  </template>
</template>
