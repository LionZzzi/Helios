import { nextTick } from 'vue'

// Compare screen positions, since fitting the new graph can also change its zoom.
// Move the same cards between layouts without changing selection or viewport state.
export async function moveCards(scene: HTMLElement, signal: AbortSignal) {
  const cards = () => Array.from(scene.querySelectorAll<HTMLElement>('[data-node]'))
  const before = new Map(cards().map((el) => [el.dataset.node, el.getBoundingClientRect()]))
  await nextTick()
  if (signal.aborted || !scene.isConnected) return

  const zoom = scene.getBoundingClientRect().width / scene.offsetWidth
  if (!zoom || !Number.isFinite(zoom)) return
  const after = cards().map((el) => ({ el, box: el.getBoundingClientRect() }))
  const timing = { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
  const animations: Animation[] = []
  for (const { el, box } of after) {
    const from = before.get(el.dataset.node)
    if (!from?.width || !box.width) {
      animations.push(el.animate([{ opacity: 0, transform: 'scale(0.94)' }, {}], timing))
      continue
    }
    const dx = (from.left - box.left) / zoom
    const dy = (from.top - box.top) / zoom
    const scale = from.width / box.width
    const transform = `translate(${dx}px, ${dy}px) scale(${scale})`
    if (dx || dy || scale !== 1)
      animations.push(
        el.animate([{ transform, transformOrigin: '0 0' }, { transformOrigin: '0 0' }], timing),
      )
  }
  // New paths already terminate at the final ports. Reveal them as the cards arrive.
  for (const el of scene.querySelectorAll('.wires, .cte-badge')) {
    animations.push(
      el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, {}], { duration: timing.duration }),
    )
  }
  const stop = () => animations.forEach((a) => a.cancel())
  signal.addEventListener('abort', stop, { once: true })
  await Promise.allSettled(animations.map((a) => a.finished))
  signal.removeEventListener('abort', stop)
}
