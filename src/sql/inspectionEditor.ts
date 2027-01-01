import { closeCompletion, completionStatus } from '@codemirror/autocomplete'
import { Prec, StateEffect } from '@codemirror/state'
import {
  activateHover,
  closeHoverTooltips,
  Decoration,
  EditorView,
  hasHoverTooltips,
  hoverTooltip,
  keymap,
  ViewPlugin,
  type Tooltip,
  type ViewUpdate,
} from '@codemirror/view'
import { h, render } from 'vue'
import type { Kind } from '../types'
import SqlHint from '../components/SqlHint.vue'
import { inspectSql, type Definition, type Insight, type CatalogDefinition } from './inspection'
import type { Target } from './metadata'
import { inputFor, scanLimit } from './completion'

type Options = {
  kind: Kind
  target: () => Target | undefined
  diagnostics: boolean
  hover: boolean
  open: (definition: CatalogDefinition) => void
  update: (count: number) => void
  missing: () => void
}

const reference = Decoration.mark({ class: 'cm-sql-ref' })
const issue = {
  warning: Decoration.mark({ class: 'cm-sql-warning' }),
  error: Decoration.mark({ class: 'cm-sql-error' }),
}

// One instance per active editor and catalog generation. Never reuse a definition
// across a change of tab, connection, schema, dialect or document.
export function inspectionEditor(options: Options) {
  let items: Insight[] = []
  let problems: Insight[] = []
  let revision = 0
  let timer: number | undefined
  let pending: Promise<void> | undefined
  let range: { from: number; to: number } | undefined
  const refresh = StateEffect.define<Insight[]>()

  function find(pos: number, side?: number) {
    return items.find(
      (item) =>
        (side === -1 ? item.from < pos : item.from <= pos) && (side === 1 ? pos < item.to : pos <= item.to),
    )
  }
  function check(view: EditorView) {
    if (pending) return pending
    clearTimeout(timer)
    const id = revision
    const input = inputFor({ state: view.state, pos: view.state.selection.main.head })
    if (!input) return
    const { sql, offset } = input
    range = { from: offset, to: offset + sql.length }
    const stale = () => revision !== id
    function publish(entries: Insight[]) {
      if (stale()) return
      const current = options.diagnostics ? entries : entries.filter((e) => !e.issue)
      const adjusted = !offset
        ? current
        : current.map((e) => {
            const d = e.definition
            return {
              ...e,
              from: e.from + offset,
              to: e.to + offset,
              definition: d && 'from' in d ? { from: d.from + offset, to: d.to + offset } : d,
            }
          })
      view.dispatch({ effects: refresh.of(adjusted) })
    }
    pending = inspectSql(
      sql,
      options.kind,
      options.target(),
      options.diagnostics ? publish : undefined,
      stale,
    ).then(publish)
    return pending
  }
  function reset(view: EditorView) {
    revision++
    clearTimeout(timer)
    pending = undefined
    range = undefined
    items = problems = []
    options.update(0)
    if (view.state.doc.length && (options.hover || options.diagnostics))
      timer = window.setTimeout(() => void check(view), 260)
  }
  const plugin = ViewPlugin.fromClass(
    class {
      decorations = Decoration.none
      constructor(view: EditorView) {
        reset(view)
      }
      update(update: ViewUpdate) {
        const pos = update.state.selection.main.head
        if (
          update.docChanged ||
          (update.selectionSet &&
            update.state.doc.length > scanLimit &&
            (!range || pos < range.from || pos > range.to))
        ) {
          reset(update.view)
          this.decorations = Decoration.none
          return
        }
        for (const tr of update.transactions)
          for (const effect of tr.effects) {
            if (!effect.is(refresh)) continue
            items = effect.value
            problems = items.filter((item) => item.issue)
            options.update(problems.length)
            this.decorations = Decoration.set(
              items.flatMap((item) => {
                const mark = item.issue ? issue[item.issue] : item.definition ? reference : undefined
                return mark ? [mark.range(item.from, item.to)] : []
              }),
            )
          }
      }
      destroy() {
        revision++
        clearTimeout(timer)
      }
    },
    { decorations: (p) => p.decorations },
  )

  function jump(view: EditorView, d: Definition) {
    closeCompletion(view)
    view.focus()
    if ('table' in d) {
      view.dispatch({ effects: closeHoverTooltips })
      options.open(d)
    } else {
      view.dispatch({
        selection: { anchor: d.from, head: d.to },
        effects: [closeHoverTooltips, EditorView.scrollIntoView(d.from, { y: 'center' })],
      })
    }
  }
  async function go(view: EditorView, pos: number) {
    const id = revision
    await check(view)
    if (id !== revision) return
    const d = find(pos)?.definition
    if (d) jump(view, d)
    else options.missing()
  }

  function tooltip(view: EditorView, item: Insight): Tooltip {
    const id = revision
    return {
      pos: item.from,
      end: item.to,
      above: !!completionStatus(view.state),
      create() {
        const dom = document.createElement('div')
        render(
          h(SqlHint, {
            item,
            onJump: () => {
              if (id === revision && item.definition) jump(view, item.definition)
            },
            onFix: (insert: string) => {
              if (id !== revision) return
              closeCompletion(view)
              view.dispatch({
                changes: { from: item.from, to: item.to, insert },
                selection: { anchor: item.from + insert.length },
                effects: closeHoverTooltips,
                userEvent: 'input.complete',
              })
              view.focus()
            },
          }),
          dom,
        )
        return { dom, offset: { x: 0, y: 5 }, destroy: () => render(null, dom) }
      },
    }
  }
  const hover = hoverTooltip(
    (view, pos, side) => {
      const item = find(pos, side)
      if (!item || (!options.hover && !item.issue)) return null
      return tooltip(view, item)
    },
    { hoverTime: 350, hideOnChange: true },
  )

  function next(view: EditorView, back = false) {
    if (!problems.length) return false
    const pos = view.state.selection.main.from
    const list = back ? [...problems].reverse() : problems
    const item = list.find((p) => (back ? p.from < pos : p.from > pos)) ?? list[0]
    closeCompletion(view)
    view.focus()
    view.dispatch({ selection: { anchor: item.from, head: item.to }, scrollIntoView: true })
    activateHover(view, item.from, 1, { tooltip: hover, until: (tr) => tr.docChanged || !!tr.selection })
    return true
  }
  const keys = keymap.of([
    {
      key: 'F12',
      run: (view) => {
        void go(view, view.state.selection.main.from)
        return true
      },
    },
    { key: 'F2', run: next, shift: (view) => next(view, true) },
    {
      key: 'Escape',
      run: (view) => {
        if (!hasHoverTooltips(view.state)) return false
        view.dispatch({ effects: closeHoverTooltips })
        return true
      },
    },
  ])
  const click = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey)
        return false
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos == null || !event.target || !(event.target as Element).closest('.cm-content')) return false
      if (pending && !find(pos)?.definition && items.some((item) => item.definition)) return false
      event.preventDefault()
      void go(view, pos)
      return true
    },
  })
  return { extension: [plugin, hover, Prec.high(keys), Prec.high(click)], next }
}
