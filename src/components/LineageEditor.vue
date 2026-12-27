<script setup lang="ts">
import { onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, placeholder, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { bracketMatching, syntaxHighlighting } from '@codemirror/language'
import { sqlTheme } from '../sqlTheme'
import type { LineageDialect } from '../lineage/model'

const props = defineProps<{ dialect: LineageDialect }>()
const emit = defineEmits<{ analyze: []; edit: [] }>()
const text = defineModel<string>({ required: true })
const root = ref<HTMLDivElement>()
const lang = new Compartment()
const language = () => sql({ dialect: props.dialect === 'postgres' ? PostgreSQL : MySQL })
let view: EditorView

onMounted(() => {
  view = new EditorView({
    parent: root.value,
    state: EditorState.create({
      doc: text.value,
      extensions: [
        EditorView.contentAttributes.of({ 'aria-label': '血缘 SQL', spellcheck: 'false' }),
        placeholder('粘贴或输入 SQL…'),
        lineNumbers(),
        history(),
        bracketMatching(),
        highlightActiveLine(),
        EditorView.lineWrapping,
        lang.of(language()),
        syntaxHighlighting(sqlTheme),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              emit('analyze')
              return true
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && text.value !== update.state.doc.toString()) {
            text.value = update.state.doc.toString()
            emit('edit')
          }
        }),
      ],
    }),
  })
})
watch(
  () => props.dialect,
  () => view.dispatch({ effects: lang.reconfigure(language()) }),
)
watch(text, (value) => {
  if (view.state.doc.toString() === value) return
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: value },
    selection: { anchor: 0 },
    scrollIntoView: true,
  })
})
onActivated(() => view.requestMeasure())
onBeforeUnmount(() => view.destroy())
</script>

<template>
  <div ref="root" class="editor lineage-editor" />
</template>

<style scoped>
.lineage-editor {
  flex: 1;
  min-height: 94px;
}
.lineage-editor :deep(.cm-editor) {
  font-size: 13px;
  line-height: 1.75;
}
.lineage-editor :deep(.cm-content) {
  padding-top: 10px;
}
.lineage-editor :deep(.cm-lineNumbers .cm-gutterElement) {
  min-width: 30px;
  padding-inline: 6px;
  color: var(--muted);
  font-size: 11px;
}
.lineage-editor :deep(.cm-gutters) {
  background: var(--chrome);
}
</style>
