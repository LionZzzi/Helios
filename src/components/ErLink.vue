<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, ChevronDown, Plus, X } from '@lucide/vue'
import { qualified, type Entity, type Pair, type Virtual } from '../er/model'
import Modal from './Modal.vue'

const props = defineProps<{ tables: Entity[]; table?: Entity; field: string }>()
const emit = defineEmits<{ close: []; add: [link: Virtual] }>()
const name = ref('')
const from = ref((props.table ?? props.tables[0]).id)
const to = ref((props.tables.find((t) => t.id !== from.value) ?? props.tables[0]).id)
const endpoints = computed(() => [from.value, to.value].map((id) => props.tables.find((t) => t.id === id)!))
const pairs = ref<Pair[]>([[props.field, '']])
const error = computed(() => {
  const [a, b] = endpoints.value
  const rows = pairs.value
  if (rows.some(([x, y]) => !a.fields.has(x) || !b.fields.has(y))) return '请选择两侧的字段'
  if (rows.some(([x, y]) => a === b && x === y)) return '不能关联同一个字段'
  if ([0, 1].some((i) => new Set(rows.map((row) => row[i])).size !== rows.length))
    return '同一侧的字段不能重复'
  if (
    a.relations.some(
      (r) =>
        r.from === a &&
        r.to === b &&
        r.pairs.length === rows.length &&
        rows.every(([x, y]) => r.pairs.some(([m, n]) => x === m && y === n)),
    )
  )
    return '该关系已存在'
  return ''
})
function save() {
  if (error.value) return
  emit('add', {
    from: from.value,
    to: to.value,
    name: name.value.trim() || pairs.value[0].join(' → '),
    pairs: pairs.value.map(([x, y]) => [x, y]),
  })
}
</script>
<template>
  <Modal title="添加虚拟关系" :width="540" @close="emit('close')">
    <form class="add-link" @submit.prevent="save">
      <p>仅在本机 ER 图中标记关联，不会向数据库添加外键。</p>
      <input v-model="name" aria-label="关系名称" placeholder="关系名称（可选）" maxlength="120" />
      <div class="pair-grid">
        <label>引用表</label>
        <span />
        <label>被引用表</label>
        <span />
        <span class="select">
          <select v-model="from" aria-label="引用表" @change="pairs = [['', '']]">
            <option v-for="t of tables" :key="t.id" :value="t.id">{{ qualified(t) }}</option>
          </select>
          <ChevronDown />
        </span>
        <ArrowRight />
        <span class="select">
          <select v-model="to" aria-label="被引用表" @change="pairs = [['', '']]">
            <option v-for="t of tables" :key="t.id" :value="t.id">{{ qualified(t) }}</option>
          </select>
          <ChevronDown />
        </span>
        <span />
        <template v-for="(pair, i) of pairs" :key="i">
          <template v-for="(t, j) of endpoints" :key="j">
            <ArrowRight v-if="j" />
            <span class="select">
              <select v-model="pair[j]" :aria-label="(j ? '被引用字段 ' : '引用字段 ') + (i + 1)">
                <option disabled value="">选择字段</option>
                <option v-for="f of t.fields.values()" :key="f.name" :value="f.name">
                  {{ f.name }} · {{ f.type }}
                </option>
              </select>
              <ChevronDown />
            </span>
          </template>
          <button
            type="button"
            class="icon"
            :disabled="pairs.length === 1"
            title="移除此列对"
            @click="pairs.splice(i, 1)"
          >
            <X />
          </button>
        </template>
      </div>
      <button type="button" class="link" @click="pairs.push(['', ''])">
        <Plus />
        添加列对
      </button>
      <footer>
        <small class="grow">{{ error }}</small>
        <button type="button" class="btn" @click="emit('close')">取消</button>
        <button class="btn primary" :disabled="!!error">添加关系</button>
      </footer>
    </form>
  </Modal>
</template>
<style scoped>
.add-link {
  padding: 0 18px 16px;
  overflow: auto;
  max-height: 75vh;
}
p,
label,
.pair-grid > svg {
  color: var(--sub);
}
.pair-grid {
  display: grid;
  align-items: center;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr) 26px;
  margin: 16px 0 8px;
}
select {
  padding-right: 28px;
  text-overflow: ellipsis;
}
.add-link footer {
  padding: 14px 0 0;
  margin-top: 10px;
}
</style>
