import { onBeforeUnmount, onMounted, reactive, ref, useTemplateRef } from 'vue'

type Bounds = { width: number; height: number }

// Each pane owns a separate transform. A resize re-fits an overview, but preserves
// the center and scale of a manually positioned view.
export function useViewport(
  bottom: number,
  fit: () => void,
  zoom: (scale: number, x?: number, y?: number) => void,
  resize = fit,
) {
  const canvas = useTemplateRef<HTMLElement>('canvas')
  const view = reactive({ x: 0, y: 0, scale: 1 })
  const size = reactive({ width: 0, height: 0 })
  const gliding = ref(false)
  let automatic = true

  function measure() {
    const el = canvas.value
    if (!el?.clientWidth || !el.clientHeight) return
    if (size.width === el.clientWidth && size.height === el.clientHeight) return
    if (!automatic) {
      view.x += (el.clientWidth - size.width) / 2
      view.y += (el.clientHeight - size.height) / 2
    }
    size.width = el.clientWidth
    size.height = el.clientHeight
    if (automatic) resize()
  }
  const observer = new ResizeObserver(measure)
  onMounted(() => {
    measure()
    observer.observe(canvas.value!)
  })
  onBeforeUnmount(() => observer.disconnect())

  function fitScale(graph: Bounds) {
    return Math.max(
      0.001,
      Math.min(1, (size.width - 28) / graph.width, (size.height - bottom - 16) / graph.height),
    )
  }
  function frame(graph: Bounds, scale = fitScale(graph)) {
    automatic = true
    gliding.value = false
    view.scale = scale
    view.x = Math.round((size.width - graph.width * scale) / 2)
    view.y = Math.round((size.height - bottom - graph.height * scale) / 2)
  }
  function manual() {
    gliding.value = false
    automatic = false
  }
  function scaleAt(scale: number, x = size.width / 2, y = size.height / 2) {
    manual()
    view.x = x - (x - view.x) * (scale / view.scale)
    view.y = y - (y - view.y) * (scale / view.scale)
    view.scale = scale
  }
  function wheel(e: WheelEvent) {
    const rect = canvas.value!.getBoundingClientRect()
    const delta = Math.max(-0.4, Math.min(0.4, e.deltaY * (e.deltaMode ? 0.06 : 0.002)))
    zoom(view.scale * Math.exp(-delta), e.clientX - rect.left, e.clientY - rect.top)
  }
  let dx = 0
  let dy = 0
  function startPan(e: PointerEvent) {
    if (e.button || !e.isPrimary || (e.target as Element).closest('button')) return
    // Pointer capture alone still extends the SQL editor selection in WebKit.
    e.preventDefault()
    const el = canvas.value!
    el.focus({ preventScroll: true })
    el.setPointerCapture(e.pointerId)
    dx = e.clientX - view.x
    dy = e.clientY - view.y
  }
  function pan(e: PointerEvent) {
    if (!canvas.value?.hasPointerCapture(e.pointerId)) return
    manual()
    view.x = e.clientX - dx
    view.y = e.clientY - dy
  }
  function key(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === '0') fit()
    else if (e.key === '+' || e.key === '=') zoom(view.scale * 1.2)
    else if (e.key === '-') zoom(view.scale / 1.2)
    else {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
      manual()
      if (e.key === 'ArrowLeft') view.x += 40
      if (e.key === 'ArrowRight') view.x -= 40
      if (e.key === 'ArrowUp') view.y += 40
      if (e.key === 'ArrowDown') view.y -= 40
    }
    e.preventDefault()
  }
  function keepVisible(x: number, y: number, width: number, height: number) {
    const left = view.x + x * view.scale
    const top = view.y + y * view.scale
    if (left < 0 || left + width * view.scale > size.width)
      view.x = size.width / 2 - (x + width / 2) * view.scale
    if (top < 0 || top + height * view.scale > size.height - bottom)
      view.y = (size.height - bottom) / 2 - (y + height / 2) * view.scale
  }

  return {
    canvas,
    view,
    size,
    gliding,
    fitScale,
    frame,
    manual,
    scaleAt,
    wheel,
    startPan,
    pan,
    key,
    keepVisible,
  }
}
