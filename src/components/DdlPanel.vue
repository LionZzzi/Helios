<script setup lang="ts">
import { computed, ref, watch, watchPostEffect } from 'vue'
import { EditorState } from '@codemirror/state'
import { Decoration, EditorView, lineNumbers } from '@codemirror/view'
import { syntaxHighlighting } from '@codemirror/language'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { Copy, LoaderCircle, X } from '@lucide/vue'
import { message, run } from '../api'
import { formatDdl } from '../sql/format'
import { ddlField } from '../sql/inspection'
import { sqlTheme } from '../sqlTheme'
import { copy, w, type DdlTarget } from '../work'
import Engine from './Engine.vue'

const props = defineProps<{ target: DdlTarget; embedded?: boolean; source?: string }>()
const location = computed(() => {
  const { profile, db, table } = props.target
  return [profile.name, db, profile.kind === 'postgres' && table.schema].filter(Boolean).join(' / ')
})
const editor = ref<HTMLDivElement>()
const text = ref('')
const fieldLocation = computed(() => {
  const { profile, column } = props.target
  return column && text.value ? ddlField(text.value, profile.kind, column) : undefined
})
const formatFailed = ref(false)
const error = ref('')
const retry = ref(0)

watch(
  [() => props.target, retry],
  async ([{ profile, db, table }], _, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    text.value = error.value = ''
    formatFailed.value = false
    try {
      const source = props.source ?? (await run<string>(profile.id, db, { action: 'ddl', table }))
      if (stale) return
      if (!source?.trim()) throw Error('没有可显示的 DDL')
      const pretty = await formatDdl(source, profile.kind)
      if (stale) return
      text.value = pretty || source
      formatFailed.value = !pretty
    } catch (e) {
      if (!stale) error.value = message(e) || '无法读取 DDL'
    }
  },
  { immediate: true },
)

watchPostEffect((onCleanup) => {
  if (!editor.value || !text.value) return
  const field = fieldLocation.value
  const view = new EditorView({
    parent: editor.value,
    doc: text.value,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ 'aria-label': 'DDL 内容', tabindex: '0' }),
      EditorView.lineWrapping,
      lineNumbers(),
      field
        ? EditorView.decorations.of(
            Decoration.set([Decoration.mark({ class: 'ddl-field' }).range(field.from, field.to)]),
          )
        : [],
      sql({ dialect: props.target.profile.kind === 'postgres' ? PostgreSQL : MySQL }),
      syntaxHighlighting(sqlTheme),
    ],
  })
  if (field) view.dispatch({ effects: EditorView.scrollIntoView(field.from, { y: 'center' }) })
  onCleanup(() => view.destroy())
})
</script>

<template>
  <aside class="ddl" aria-label="查看 DDL">
    <div class="bar side-head">
      <strong>{{ embedded ? '当前定义' : 'DDL' }}</strong>
      <span class="grow" />
      <button class="icon" title="复制 DDL" :disabled="!text" @click="copy(text)"><Copy /></button>
      <button v-if="!embedded" class="icon" title="关闭侧栏" @click="w.panel = ''"><X /></button>
    </div>
    <div v-if="!embedded" class="target">
      <strong class="name" :title="target.table.name">
        {{ target.table.name }}{{ target.column ? '.' + target.column : '' }}
      </strong>
      <small class="line">
        <Engine :kind="target.profile.kind" />
        <span class="name" :title="location">{{ location }}</span>
      </small>
    </div>
    <div v-if="error" class="scroll">
      <div class="failure" role="alert">{{ error }}</div>
      <button class="link" @click="retry++">重试</button>
    </div>
    <div v-else-if="!text" class="center sub" role="status">
      <LoaderCircle class="spin" />
      正在读取 DDL…
    </div>
    <template v-else>
      <small v-if="formatFailed" role="status">无法格式化，已显示原文</small>
      <small v-if="target.column && !fieldLocation" role="status">未定位到字段声明，已显示对象定义</small>
      <div ref="editor" class="editor" />
    </template>
  </aside>
</template>

<style scoped>
.target {
  display: grid;
  gap: 3px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.target .line {
  min-width: 0;
}
.target .engine {
  width: 14px;
  height: 14px;
}
.scroll,
.ddl > small {
  padding: 8px 10px;
}
.editor {
  flex: 1;
}
.editor :deep(.cm-editor) {
  font-size: 12px;
}
.editor :deep(.ddl-field) {
  border-radius: 3px;
  background: color-mix(in srgb, var(--amber) 27%, transparent);
  outline: 1px solid var(--amber);
}
.editor :deep(.cm-scroller) {
  line-height: 1.65;
}
.editor :deep(.cm-content) {
  padding-top: 8px;
}
.editor :deep(.cm-line) {
  --wrap-indent: min(4ch, 13%);
  padding-left: calc(6px + var(--wrap-indent));
  text-indent: calc(-1 * var(--wrap-indent));
}
.editor :deep(.cm-gutters) {
  background: var(--chrome);
  color: var(--sub);
  font-size: 11px;
}
.editor :deep(.cm-lineNumbers .cm-gutterElement) {
  min-width: 30px;
  padding-inline: 6px;
}
</style>
