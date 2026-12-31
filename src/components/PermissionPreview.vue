<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, ChevronDown, ChevronUp, Copy, LoaderCircle, Minus, Plus, RotateCcw } from '@lucide/vue'
import { classHighlighter, highlightCode } from '@lezer/highlight'
import { MySQL, PostgreSQL } from '@codemirror/lang-sql'
import { copy } from '../work'
import type { permissionPlan } from '../permissions'

const props = defineProps<{
  plan: ReturnType<typeof permissionPlan>
  pg: boolean
  disabled: boolean
  applying: boolean
}>()
defineEmits<{ reset: []; apply: [] }>()
const expanded = ref(true)
watch(
  () => !!props.plan.sql,
  (present) => {
    if (present) expanded.value = true
  },
)
const tokens = computed(() => {
  const sql = props.plan.sql
  const parts: { text: string; style: string }[] = []
  const tree = (props.pg ? PostgreSQL : MySQL).language.parser.parse(sql)
  highlightCode(
    sql,
    tree,
    classHighlighter,
    (text, style) => parts.push({ text, style }),
    () => parts.push({ text: '\n', style: '' }),
  )
  return parts
})
</script>
<template>
  <section class="permission-preview" aria-label="待变更权限">
    <div class="line preview-row">
      <button
        class="fold"
        :disabled="!plan.sql"
        @click="expanded = !expanded"
        :aria-expanded="!!plan.sql && expanded"
      >
        <ChevronUp v-if="plan.sql && expanded" />
        <ChevronDown v-else />
        SQL 预览
      </button>
      <template v-if="plan.sql">
        <span v-if="plan.added" class="line added">
          <Plus />
          新增 {{ plan.added }}
        </span>
        <span v-if="plan.removed" class="line removed">
          <Minus />
          撤销 {{ plan.removed }}
        </span>
        <span class="sub">{{ plan.users }} 个{{ pg ? '角色' : '用户' }} · {{ plan.objects }} 个对象</span>
      </template>
      <span v-else class="sub">勾选或取消勾选权限后预览变更</span>
      <span class="grow" />
      <span v-if="plan.sql" class="sub hint">应用后自动刷新权限</span>
      <button class="icon" :disabled="!plan.sql" title="复制变更 SQL" @click="copy(plan.sql)">
        <Copy />
      </button>
      <button :disabled="!plan.sql || applying" title="重置全部变更" @click="$emit('reset')">
        <RotateCcw />
        重置
      </button>
      <button
        class="btn primary"
        :disabled="!plan.sql || disabled"
        title="直接执行全部待变更的权限，包括筛选后隐藏的项"
        @click="$emit('apply')"
      >
        <LoaderCircle v-if="applying" class="spin" />
        <Check v-else />
        {{ applying ? '应用中…' : '应用变更' }}
      </button>
    </div>
    <pre
      v-if="plan.sql && expanded"
      aria-label="变更 SQL"
    ><span v-for="(t,i) in tokens" :key="i" :class="t.style">{{t.text}}</span></pre>
  </section>
</template>
<style scoped>
.permission-preview {
  flex: none;
  padding: 9px 14px 10px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  container-type: inline-size;
}
.preview-row {
  gap: 8px;
}
.preview-row .btn {
  font-size: 12px;
  min-height: 29px;
  padding: 5px 10px;
  gap: 5px;
}
svg {
  width: 14px;
  height: 14px;
}
.fold {
  font-weight: 600;
  padding-left: 2px;
}
.fold:disabled {
  opacity: 1;
}
.added,
.removed {
  gap: 3px;
  font-weight: 550;
  white-space: nowrap;
}
.added {
  color: var(--green);
}
.removed {
  color: var(--red);
}
pre {
  color: var(--fg);
  font: 12px/1.65 var(--mono);
  max-height: clamp(65px, 13vh, 160px);
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
  background: var(--chrome);
  border: 1px solid var(--line);
  border-radius: 6px;
  margin: 8px 0 0;
  padding: 8px 11px;
}
.tok-keyword {
  color: var(--sql-keyword);
}
.tok-string,
.tok-string2 {
  color: var(--sql-string);
}
.tok-typeName,
.tok-variableName {
  color: var(--sql-name);
}
@container (max-width:730px) {
  .hint {
    display: none;
  }
}
@container (max-width:565px) {
  .preview-row .sub,
  .added svg,
  .removed svg,
  .preview-row .btn svg {
    display: none;
  }
  .preview-row {
    gap: 4px;
  }
  .preview-row button {
    padding-inline: 4px;
  }
}
@container (max-width:380px) {
  .preview-row {
    flex-wrap: wrap;
  }
  .preview-row .icon {
    display: none;
  }
  .preview-row button {
    gap: 2px;
  }
  .preview-row button:not(.fold) svg {
    display: none;
  }
}
</style>
