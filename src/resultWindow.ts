import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { message } from './api'
import { notify } from './work'
import { prefs } from './preferences'
import type { Cell } from './types'
import type { Result } from './queryResults'

// The fixed height matches .data td. Compress only the off-screen spacers
// for results that would otherwise exceed WebKit's maximum element height.
const height = 26
const maxRows = 300_000
const margin = 8

export function useResultWindow(
  result: () => Result | undefined,
  scroller: Ref<HTMLElement | undefined>,
  selected: () => number | undefined,
) {
  const top = ref(0)
  const viewport = ref(0)
  const viewportWidth = ref(0)
  const header = ref(0)
  const total = computed(() => result()?.batch?.loaded ?? 0)
  const excess = computed(() => Math.max(0, total.value - maxRows))
  const maxScroll = computed(() =>
    Math.max(1, Math.min(total.value, maxRows) * height + header.value - viewport.value),
  )
  const shift = computed(() => Math.round(excess.value * Math.min(1, top.value / maxScroll.value)))
  const start = computed(() => Math.max(0, Math.floor(top.value / height) + shift.value - margin))
  const end = computed(() =>
    Math.min(total.value, start.value + Math.ceil(viewport.value / height) + 2 * margin),
  )
  const before = computed(() => (start.value - shift.value) * height)
  const after = computed(() => Math.max(0, (total.value - end.value - excess.value + shift.value) * height))
  const indices = computed(() => Array.from({ length: end.value - start.value }, (_, i) => start.value + i))

  // As the virtual scrollbar compresses, keep the row being inspected anchored.
  watch(total, (n, previous) => {
    const el = scroller.value
    if (n <= maxRows || !el || !top.value) return
    const oldHeight = maxScroll.value + Math.max(0, previous - maxRows) * height
    el.scrollTop = (top.value * oldHeight) / (maxScroll.value + excess.value * height)
    top.value = el.scrollTop
  })

  watch(
    scroller,
    (el, _, onCleanup) => {
      if (!el) return
      const measure = () => {
        if (!el.clientHeight) return
        viewportWidth.value = el.clientWidth
        if (!result()?.batch) return
        viewport.value = el.clientHeight
        header.value = el.querySelector('thead')?.offsetHeight ?? 0
      }
      const observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.height > 0) measure()
      })
      observer.observe(el)
      measure()
      onCleanup(() => observer.disconnect())
    },
    { flush: 'post' },
  )

  function scroll() {
    const el = scroller.value
    const batch = result()?.batch
    if (!el || !batch) return
    const down = el.scrollTop > top.value
    top.value = Math.max(0, el.scrollTop)
    if (down && prefs.queryAutoFetch && el.scrollHeight - el.scrollTop - el.clientHeight <= height * 5) {
      void batch.fetch()
    }
  }
  function reveal(row: number) {
    const el = scroller.value
    if (!el || !result()?.batch) return
    const pos = (row - shift.value) * height
    if (pos < top.value || pos + height > top.value + viewport.value - header.value) {
      const y = pos < top.value ? row * height : (row + 1) * height + header.value - viewport.value
      el.scrollTop = (y * maxScroll.value) / (maxScroll.value + excess.value * height)
      scroll()
    }
  }

  const cached = shallowRef(new Map<number, Cell[]>())
  function row(index: number) {
    return result()?.rows[index] ?? cached.value.get(index)
  }
  // Coalesce fast scrolling. At most one local read is in flight per grid.
  let reading = false
  async function fill() {
    const grid = result()
    if (reading || !grid?.batch) return
    reading = true
    try {
      while (grid === result() && scroller.value) {
        const missing = indices.value.find((i) => !row(i))
        if (missing === undefined) return
        // Read slightly above the viewport when scrolling back. A page of
        // wide rows can be shorter than that lookbehind.
        let offset = Math.max(grid.rows.length, missing - margin)
        let rows = await grid.batch.read(offset, Math.min(96, total.value - offset))
        if (offset + rows.length <= missing) {
          offset = missing
          rows = await grid.batch.read(offset, Math.min(96, total.value - offset))
        }
        if (grid !== result() || !scroller.value) return
        const next = new Map<number, Cell[]>()
        for (const [i, value] of cached.value) {
          if (i === selected() || (i >= start.value - margin && i < end.value + margin)) next.set(i, value)
        }
        rows.forEach((r, i) => next.set(offset + i, r))
        cached.value = next
      }
    } catch (e) {
      if (grid === result() && scroller.value) notify(message(e), true)
    } finally {
      reading = false
    }
  }
  watch([start, end, scroller], fill, { flush: 'post' })
  return { indices, before, after, row, scroll, reveal, viewportWidth }
}
