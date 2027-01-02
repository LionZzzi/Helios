import { computed, onBeforeUnmount, ref, shallowRef, type Ref } from 'vue'

// Rows are positions in the current page (including inserts) or loaded result.
// Columns always refer to the original result, even after a display reorder.
export type Point = { r: number; c: number }
export type Band = { start: number; end: number; columns: Set<number> }
export type Selection = {
  mode: 'rows' | 'cells' | 'columns' | 'all'
  anchor: Point
  focus: Point
  bands: Band[]
}

function bandAt(bands: Band[], row: number) {
  return bands.find((b) => b.start <= row && row < b.end)
}

// Split only at selection boundaries. Selecting a million rows still needs one band.
function combine(base: Band[], area: Band, remove: boolean) {
  const edges = [...new Set([...base, area].flatMap((b) => [b.start, b.end]))].sort((a, b) => a - b)
  const next: Band[] = []
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1],
      end = edges[i]
    const columns = new Set(bandAt(base, start)?.columns)
    if (start >= area.start && start < area.end) {
      for (const c of area.columns) {
        if (remove) columns.delete(c)
        else columns.add(c)
      }
    }
    if (columns.size) next.push({ start, end, columns })
  }
  return next
}

export function useGridSelection(
  scroller: Ref<HTMLElement | undefined>,
  order: Ref<number[]>,
  length: Ref<number>,
) {
  const selection = shallowRef<Selection>()
  const dragging = ref(false)
  const bands = computed(() => selection.value?.bands ?? [])
  const columns = computed(() => {
    const chosen = new Set(bands.value.flatMap((b) => [...b.columns]))
    return order.value.filter((c) => chosen.has(c))
  })
  const rows = computed(() => bands.value.reduce((n, b) => n + b.end - b.start, 0))
  const count = computed(() => bands.value.reduce((n, b) => n + (b.end - b.start) * b.columns.size, 0))
  function contains(r: number, c: number) {
    return !!bandAt(bands.value, r)?.columns.has(c)
  }
  function rowSelected(r: number) {
    return selection.value?.mode === 'rows' && !!bandAt(bands.value, r)
  }
  function change(mode: Selection['mode'], anchor: Point, focus: Point, base: Band[] = [], remove = false) {
    const fullWidth = mode === 'rows' || mode === 'all'
    const fullHeight = mode === 'columns' || mode === 'all'
    const left = order.value.indexOf(anchor.c),
      right = order.value.indexOf(focus.c)
    const area = {
      start: fullHeight ? 0 : Math.min(anchor.r, focus.r),
      end: fullHeight ? length.value : Math.max(anchor.r, focus.r) + 1,
      columns: new Set(
        fullWidth ? order.value : order.value.slice(Math.min(left, right), Math.max(left, right) + 1),
      ),
    }
    // A header can be selected for its name even when there are no records.
    if (mode === 'columns' && base.length) {
      const chosen = new Set(base[0].columns)
      for (const c of area.columns) {
        if (remove) chosen.delete(c)
        else chosen.add(c)
      }
      area.columns = chosen
    }
    const result =
      mode === 'columns'
        ? area.columns.size
          ? [area]
          : []
        : base.length
          ? combine(base, area, remove)
          : [area]
    // A toggle can remove the active position. Never copy or edit a deselected record.
    if (remove && result.length) {
      const first = result[0]
      anchor = focus = { r: first.start, c: mode === 'rows' ? -1 : [...first.columns][0] }
    }
    selection.value = result.length ? { mode, anchor, focus, bands: result } : undefined
  }
  function single(r: number, c: number) {
    change(c < 0 ? 'rows' : 'cells', { r, c }, { r, c })
  }
  function clear() {
    stop()
    selection.value = undefined
  }
  let stop = () => {}
  function start(e: PointerEvent, origin: Point) {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('input, button, textarea')))
      return
    stop()
    const el = scroller.value!
    el.focus({ preventScroll: true })
    const mode = origin.c < 0 ? 'rows' : 'cells'
    const previous = selection.value
    const same = previous?.mode === mode
    const anchor = e.shiftKey && same ? previous.anchor : origin
    const base = (e.ctrlKey || e.metaKey) && same ? previous.bands : []
    const remove = !!base.length && (mode === 'rows' ? rowSelected(origin.r) : contains(origin.r, origin.c))
    let last = origin
    change(mode, anchor, origin, base, remove)
    const controller = new AbortController()
    const options = { signal: controller.signal }
    let frame = 0
    const rect = el.getBoundingClientRect()
    const head = el.querySelector('thead')!.offsetHeight
    let pointer = e
    function move() {
      frame = 0
      const { clientX: x, clientY: y } = pointer
      const top = rect.top + head,
        bottom = rect.top + el.clientHeight,
        right = rect.left + el.clientWidth
      const velocity = (x: number, a: number, b: number) =>
        Math.min(24, Math.max(0, x - b + 14)) - Math.min(24, Math.max(0, a + 14 - x))
      const dy = velocity(y, top, bottom),
        dx = mode === 'rows' ? 0 : velocity(x, rect.left, right)
      const px = Math.min(right - 2, Math.max(rect.left + 2, x))
      const py = Math.min(bottom - 2, Math.max(top + 1, y))
      const cell = document.elementFromPoint(px, py)?.closest<HTMLElement>('td[data-row]')
      if (cell && el.contains(cell)) {
        const r = Number(cell.dataset.row)
        const c =
          mode === 'rows' ? -1 : cell.dataset.col === undefined ? order.value[0] : Number(cell.dataset.col)
        if (r !== last.r || c !== last.c) {
          last = { r, c }
          change(mode, anchor, last, base, remove)
        }
      }
      if (dx || dy) {
        el.scrollBy(dx, dy)
        frame = requestAnimationFrame(move)
      }
    }
    stop = () => {
      controller.abort()
      cancelAnimationFrame(frame)
      dragging.value = false
      stop = () => {}
    }
    window.addEventListener(
      'pointermove',
      (ev) => {
        if (ev.pointerId !== e.pointerId) return
        if (!(ev.buttons & 1)) return stop()
        if (!dragging.value && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return
        dragging.value = true
        pointer = ev
        if (!frame) frame = requestAnimationFrame(move)
      },
      options,
    )
    window.addEventListener(
      'pointerup',
      (ev) => {
        if (ev.pointerId !== e.pointerId) return
        if (dragging.value) {
          cancelAnimationFrame(frame)
          pointer = ev
          move()
        }
        stop()
      },
      options,
    )
    window.addEventListener('pointercancel', stop, options)
    window.addEventListener('blur', stop, options)
  }
  onBeforeUnmount(() => stop())
  return {
    selection,
    bands,
    columns,
    rows,
    count,
    contains,
    rowSelected,
    single,
    change,
    clear,
    start,
    dragging,
  }
}
