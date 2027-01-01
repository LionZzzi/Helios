<script setup lang="ts">
import { onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  placeholder,
  highlightActiveLine,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { bracketMatching, syntaxHighlighting } from '@codemirror/language'
import { sqlTheme } from '../sqlTheme'
import type { LineageDialect, SqlRange } from '../lineage/model'

const props = defineProps<{ dialect: LineageDialect; highlight?: SqlRange; readonly?: boolean }>()
const emit = defineEmits<{ analyze: []; edit: []; locate: [pos: number]; preview: [pos?: number] }>()
const text = defineModel<string>({ required: true })
const root = ref<HTMLDivElement>()
const lang = new Compartment()
const marks = new Compartment()
function mark(range?: SqlRange) {
  if (!view) return
  const valid = range && range.from >= 0 && range.to <= view.state.doc.length && range.from < range.to
  const decorations = valid
    ? Decoration.set([Decoration.mark({ class: 'lineage-mark' }).range(range.from, range.to)])
    : Decoration.none
  view.dispatch({
    effects: [
      marks.reconfigure(EditorView.decorations.of(decorations)),
      ...(valid ? [EditorView.scrollIntoView(range.from, { y: 'nearest' })] : []),
    ],
  })
}
watch(
  () => props.highlight,
  (range) => mark(range),
  { flush: 'post' },
)
defineExpose({ mark, focus: () => view?.focus() })
const language = () => sql({ dialect: props.dialect === 'postgres' ? PostgreSQL : MySQL })
let view: EditorView

onMounted(() => {
  view = new EditorView({
    parent: root.value,
    state: EditorState.create({
      doc: text.value,
      extensions: [
        EditorState.readOnly.of(!!props.readonly),
        EditorView.editable.of(!props.readonly),
        EditorView.contentAttributes.of({
          'aria-label': props.readonly ? '对象 SQL 定义' : '血缘 SQL',
          spellcheck: 'false',
          ...(props.readonly ? { tabindex: '0', 'aria-readonly': 'true' } : {}),
        }),
        placeholder('粘贴或输入 SQL…'),
        lineNumbers(),
        marks.of([]),
        EditorView.domEventHandlers({
          click(e, editor) {
            if (!editor.state.selection.main.empty) return
            const pos = editor.posAtCoords(e)
            if (pos != null) emit('locate', pos)
          },
          mousemove(e, editor) {
            emit('preview', editor.posAtCoords(e) ?? undefined)
          },
          mouseleave() {
            emit('preview')
          },
        }),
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
              if (!props.readonly) emit('analyze')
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
  if (props.highlight) mark(props.highlight)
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
onActivated(() => view?.requestMeasure())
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
.lineage-editor :deep(.lineage-mark) {
  background: color-mix(in srgb, var(--blue) 16%, transparent);
  border-bottom: 2px solid var(--blue);
  border-radius: 2px;
}
</style>
