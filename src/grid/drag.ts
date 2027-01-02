import { ref, onBeforeUnmount, type Ref } from 'vue'

export function useColumnDrag(
  scroller: Ref<HTMLElement | undefined>,
  move: (from: number, to: number) => void,
  select: (column: number, event: MouseEvent) => void,
) {
  const ghost = ref<{ from: number; to: number; left: number; top: number }>()
  let cancel = () => {}
  function begin(from: number, e: PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    cancel()
    const el = scroller.value!
    el.focus({ preventScroll: true })
    const controller = new AbortController()
    const options = { signal: controller.signal }
    let frame = 0
    let x = e.clientX
    function preview() {
      const rect = el.getBoundingClientRect()
      const dx =
        Math.min(25, Math.max(x - rect.right + 36, 0)) - Math.min(25, Math.max(rect.left + 68 - x, 0))
      if (dx) el.scrollLeft += dx
      const heads = Array.from(el.querySelectorAll<HTMLElement>('th[data-col]'))
      const target = heads.find((h) => x < h.getBoundingClientRect().right) ?? heads.at(-1)
      if (!target) return
      ghost.value = {
        from,
        to: Number(target.dataset.col),
        left: Math.max(4, Math.min(window.innerWidth - 156, x - 22)),
        top: Math.max(4, rect.top - 31),
      }
      frame = dx ? requestAnimationFrame(preview) : 0
    }
    cancel = () => {
      controller.abort()
      cancelAnimationFrame(frame)
      ghost.value = undefined
      cancel = () => {}
    }
    window.addEventListener(
      'pointermove',
      (ev) => {
        if (ev.pointerId !== e.pointerId) return
        if (!(ev.buttons & 1)) return cancel()
        x = ev.clientX
        if (!ghost.value && Math.abs(x - e.clientX) < 6) return
        cancelAnimationFrame(frame)
        preview()
      },
      options,
    )
    window.addEventListener(
      'pointerup',
      (ev) => {
        if (ev.pointerId !== e.pointerId) return
        const target = ghost.value?.to
        cancel()
        if (!el.contains(document.elementFromPoint(ev.clientX, ev.clientY))) return
        if (target === undefined) select(from, e)
        else move(from, target)
      },
      options,
    )
    window.addEventListener('blur', cancel, options)
    window.addEventListener('pointercancel', cancel, options)
    window.addEventListener(
      'keydown',
      (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault()
          cancel()
        }
      },
      options,
    )
  }
  onBeforeUnmount(() => cancel())
  return { ghost, begin }
}
