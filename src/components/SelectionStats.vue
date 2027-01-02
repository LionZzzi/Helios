<script setup lang="ts">
import { ref, shallowRef, watchEffect } from 'vue'
import { ChevronDown, Sigma, Copy } from '@lucide/vue'
import Modal from './Modal.vue'
import { copy } from '../work'
import { message } from '../api'
import { statistics, detailLimit } from '../grid/statistics'
import type { Source } from '../grid/read'

const props = defineProps<{
  source: Source
  count: number
  rows: number
  dragging: boolean
  scope: string
}>()
const info = shallowRef<Awaited<ReturnType<typeof statistics>>>()
const error = ref(''),
  open = ref(false)
watchEffect((cleanup) => {
  const data = props.source
  info.value = undefined
  error.value = ''
  if (props.dragging) return
  let cancelled = false
  const timer = setTimeout(async () => {
    try {
      const result = await statistics(data, () => cancelled)
      if (!cancelled) info.value = result
    } catch (e) {
      if (!cancelled) error.value = message(e)
    }
  }, 50)
  cleanup(() => {
    cancelled = true
    clearTimeout(timer)
  })
})
const metrics = {
  cells: '格数',
  count: '数值',
  nulls: 'NULL',
  sum: '求和',
  average: '平均值',
  min: '最小值',
  max: '最大值',
  median: '中位数',
  distinct: '数值去重',
}
const keys = Object.keys(metrics) as (keyof typeof metrics)[]
function copyAll() {
  if (!info.value) return
  const rows = [info.value.total, ...info.value.fields]
  void copy(
    [['字段', ...Object.values(metrics)], ...rows.map((f) => [f.name, ...keys.map((k) => f[k] ?? '—')])]
      .map((row) => row.join('\t'))
      .join('\n'),
  )
}
</script>

<template>
  <button
    class="grid-stat"
    aria-label="选区统计"
    :title="scope + ' · ' + rows + ' 行 · ' + count + ' 格 · 点击查看分列统计'"
    @click="open = true"
  >
    <Sigma />
    <span v-if="error" class="danger">统计失败</span>
    <template v-else>
      <span class="grid-count">{{ rows }} 行 · {{ count }} 格</span>
      <template v-if="info?.total.count">
        <strong>求和 {{ info.total.sum }}</strong>
        <span class="avg">均值 {{ info.total.average }}</span>
      </template>
      <span v-else-if="info?.total.nulls">NULL {{ info.total.nulls }}</span>
      <span v-else-if="!info">…</span>
    </template>
    <ChevronDown class="more" />
  </button>
  <Teleport to="body">
    <Modal v-if="open" title="选区统计" :width="828" @close="open = false">
      <p class="detail">
        {{ scope }} · 已选 {{ rows }} 行，{{ source.columns.length }} 列，{{ count }}
        格。平均值只计数值，跳过 NULL、DEFAULT 和文本。
      </p>
      <p v-if="error" class="failure">{{ error }}</p>
      <template v-else-if="info">
        <div class="stat-scroll">
          <table>
            <thead>
              <tr>
                <th>字段</th>
                <th v-for="k in keys" :key="k">{{ metrics[k] }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(field, i) in [info.total, ...info.fields]" :key="i">
                <th>{{ field.name }}</th>
                <td v-for="k in keys" :key="k">
                  <button
                    v-if="field[k] != null"
                    :title="'复制' + metrics[k]"
                    @click="copy(String(field[k]))"
                  >
                    {{ field[k] }}
                  </button>
                  <span v-else>—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="detail">
          点击数字复制。跨列合计会合并所选数值。
          <template v-if="!info.detailed">超过 {{ detailLimit }} 格时不计算中位数和去重数。</template>
        </p>
      </template>
      <p v-else>正在读取选区…</p>
      <footer>
        <button class="btn" :disabled="!info" @click="copyAll">
          <Copy />
          复制全部
        </button>
        <button class="btn primary" @click="open = false">关闭</button>
      </footer>
    </Modal>
  </Teleport>
</template>

<style scoped>
.grid-foot .grid-stat {
  min-width: 96px;
  flex: none;
  gap: 7px;
  max-width: 42cqw;
  color: var(--fg);
  padding-inline: 5px;
}
.grid-stat svg,
.grid-stat strong {
  color: var(--blue);
}
.grid-stat span,
.grid-stat strong {
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 30px;
}
.grid-stat strong {
  flex-shrink: 0.65;
}
.grid-stat svg {
  flex: none;
}
.stat-scroll {
  overflow: auto;
  max-height: 52vh;
  border: 1px solid var(--line);
  border-radius: 8px;
}
table {
  min-width: 100%;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
td,
th {
  padding: 5px 8px;
  border-bottom: 1px solid var(--line);
}
thead th {
  position: sticky;
  top: 0;
  background: var(--chrome);
  color: var(--sub);
  z-index: 1;
}
th:first-child {
  position: sticky;
  left: 0;
  background: var(--raised);
  text-align: left;
}
thead th:first-child {
  z-index: 2;
  background: var(--chrome);
}
tbody tr:first-child > * {
  background: var(--select);
  color: var(--blue);
  font-weight: 600;
}
td button {
  margin-left: auto;
  padding: 3px;
}
td span {
  padding: 3px;
  color: var(--sub);
}
@container (max-width:680px) {
  .grid-stat .avg {
    display: none;
  }
}
@container (max-width:530px) {
  .grid-foot .grid-stat {
    min-width: 0;
    gap: 3px;
    padding-inline: 3px;
    max-width: 31cqw;
  }
  .grid-stat:has(strong) .grid-count,
  .grid-stat .more {
    display: none;
  }
}
</style>
