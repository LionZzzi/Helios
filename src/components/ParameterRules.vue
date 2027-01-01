<script setup lang="ts">
import { ref } from 'vue'
import type { ParameterRule } from '../sql/parameters'
import { queryRules } from '../preferences'
import type { Kind } from '../types'
import Modal from './Modal.vue'

const props = defineProps<{ rules: ParameterRule; kind: Kind }>()
defineEmits<{ close: []; apply: [rules: ParameterRule] }>()
const draft = ref({ ...props.rules })
const choices = {
  named: [':name', '命名参数，同名共用一个值'],
  native: props.kind === 'postgres' ? ['$1', '按编号填写，可重复引用'] : ['?', '匿名参数，按出现顺序填写'],
  braces: ['${name}', '大括号命名参数'],
  brackets: ['[$name]', '方括号命名参数'],
}
</script>
<template>
  <Modal title="SQL 参数设置" :width="430" @close="$emit('close')">
    <p>选择当前查询页要识别的占位符。仅匹配引号和注释外的值，执行单条 SQL 时填写。</p>
    <label v-for="([example, description], key) of choices" :key="key" class="remember">
      <input type="checkbox" v-model="draft[key]" />
      <code>{{ example }}</code>
      {{ description }}
    </label>
    <footer>
      <button class="link" @click="draft = queryRules()">恢复默认</button>
      <span class="grow" />
      <button class="btn" @click="$emit('close')">取消</button>
      <button class="btn primary" @click="$emit('apply', draft)">完成</button>
    </footer>
  </Modal>
</template>
<style scoped>
p {
  margin: -6px 0 14px;
  color: var(--sub);
  line-height: 1.6;
}
label {
  padding: 10px 3px;
  border-bottom: 1px solid var(--line);
}
code {
  width: 84px;
  margin-left: 6px;
  font: 13px var(--mono);
  color: var(--fg);
}
</style>
