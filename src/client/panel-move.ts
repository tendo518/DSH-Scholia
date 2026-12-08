import type { PointerEvent as ReactPointerEvent } from 'react'

interface Move {
  panel: DOMRect
  x: number
  y: number
}

/** Drag the window surface while leaving the editor and its buttons interactive. */
export function startPanelDrag(event: ReactPointerEvent<HTMLDivElement>, apply: (move: Move) => void) {
  event.stopPropagation()
  if (event.button !== 0 || !event.isPrimary) return
  if (event.target instanceof Element && event.target.closest('button, textarea, input, select, a')) return

  event.preventDefault()
  const window = event.currentTarget
  const panel = window.getBoundingClientRect()
  const startX = event.clientX
  const startY = event.clientY
  const pointer = event.pointerId
  let moved = false
  const move = (next: PointerEvent) => {
    if (next.pointerId !== pointer) return
    const x = next.clientX - startX
    const y = next.clientY - startY
    if (!moved && Math.abs(x) + Math.abs(y) < 2) return
    moved = true
    apply({ panel, x, y })
  }
  window.setPointerCapture(pointer)
  window.addEventListener('pointermove', move)
  window.addEventListener('lostpointercapture', () => window.removeEventListener('pointermove', move), {
    once: true,
  })
}

/** Convert a proposed edge into its offset within the available travel. */
export function boundedOffset(edge: number, start: number, extent: number, size: number) {
  return Math.max(0, Math.min(Math.max(0, extent - size), edge - start))
}
