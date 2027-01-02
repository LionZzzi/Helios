import { computed, ref, watch, type Ref } from 'vue'
import { notify } from '../work'
import type { Tab, Column } from '../types'
import type { Result } from '../queryResults'

type Layout = { order: number[]; hidden: number[]; pins: number[]; widths: Record<number, number> }
const defaults = (columns: Column[]): Layout => ({
  order: columns.map((_, i) => i),
  widths: {},
  hidden: [],
  pins: [],
})

// Persist only a layout fingerprint and positions, never query text or cell contents.
function fingerprint(value: string) {
  let a = 0,
    b = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    a = Math.imul(a ^ ch, 16777619)
    b = Math.imul(b + ch, 31)
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
}

export function useGridLayout(tab: Tab, grid: Ref<Result | undefined>, cols: Ref<Column[]>) {
  const state = ref<Layout>(defaults(cols.value))
  const key = computed(() => {
    const data = grid.value
    if (!data?.columns.length) return ''
    const target = data.target ?? [tab.id, tab.db, tab.table?.schema, tab.table?.name]
    const shape = data.columns.map((c) => [c.name, c.ty])
    return 'helios.grid.' + fingerprint(JSON.stringify([target, tab.table ? null : data.sql, shape]))
  })
  watch(
    key,
    (k) => {
      const layout = defaults(cols.value)
      if (k)
        try {
          const saved = JSON.parse(localStorage.getItem(k) ?? 'null') as Layout | null
          if (
            saved &&
            Array.isArray(saved.order) &&
            saved.order.length === layout.order.length &&
            layout.order.every((c) => saved.order.includes(c))
          ) {
            layout.order = saved.order
            const valid = (list: unknown) =>
              Array.isArray(list)
                ? Array.from(new Set<number>(list)).filter((c) => layout.order.includes(c))
                : []
            layout.hidden = valid(saved.hidden).slice(0, layout.order.length - 1)
            layout.pins = valid(saved.pins).filter((c) => !layout.hidden.includes(c))
            for (const c of layout.order) {
              const w = saved.widths?.[c]
              if (Number.isFinite(w) && w >= 64 && w <= 1600) layout.widths[c] = w
            }
          }
        } catch {
          /* Ignore a malformed or inaccessible local layout. */
        }
      state.value = layout
    },
    { immediate: true, flush: 'sync' },
  )
  function save() {
    if (!key.value) return
    try {
      localStorage.setItem(key.value, JSON.stringify(state.value))
    } catch {
      notify('列布局仅在本次打开时生效', true)
    }
  }
  const arranged = computed(() => [
    ...state.value.pins,
    ...state.value.order.filter((c) => !state.value.pins.includes(c)),
  ])
  const order = computed(() => arranged.value.filter((c) => !state.value.hidden.includes(c)))
  function move(from: number, to: number) {
    if (from === to) return
    const { pins, order } = state.value
    if (pins.includes(from) !== pins.includes(to)) {
      notify('请先解除冻结，再跨区移动列')
      return
    }
    const target = pins.includes(from) ? pins : order
    const index = target.indexOf(to)
    target.splice(index, 0, ...target.splice(target.indexOf(from), 1))
    save()
  }
  function hide(columns: number[]) {
    const hidden = [...new Set([...state.value.hidden, ...columns])]
    if (hidden.length >= cols.value.length) {
      notify('至少保留一列可见')
      return
    }
    state.value.hidden = hidden
    state.value.pins = state.value.pins.filter((c) => !hidden.includes(c))
    save()
  }
  function show(columns?: number[]) {
    state.value.hidden = columns ? state.value.hidden.filter((c) => !columns.includes(c)) : []
    save()
  }
  function pin(columns: number[], enabled: boolean) {
    const layout = state.value
    if (enabled) {
      if (layout.hidden.some((c) => columns.includes(c))) {
        layout.hidden = layout.hidden.filter((c) => !columns.includes(c))
      }
      layout.pins = [...new Set([...layout.pins, ...columns])]
    } else layout.pins = layout.pins.filter((c) => !columns.includes(c))
    save()
  }
  function reset() {
    state.value = defaults(cols.value)
    save()
  }
  return { order, arranged, state, save, move, hide, show, pin, reset }
}
export type GridLayout = ReturnType<typeof useGridLayout>
