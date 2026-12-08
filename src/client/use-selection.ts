import * as React from 'react'
import type { PageSize, Rect, Placement } from '../shared/document.js'
import type { PageNodes, TextItem, Edit, Draft, Picked, Swipe, Point } from './types.js'
import {
  boxesInRect,
  splitColumns,
  mergeLineBoxes,
  itemsInRect,
  joinText,
  textInRect,
} from './text-geometry.js'

/** Translate a pointer position into page fractions. */
function fractionOf(event: { clientX: number; clientY: number }, element: HTMLElement) {
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 }
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  }
}

/** The box a click in point mode marks, before it is snapped to text. */
function pointBox(page: number, at: Point) {
  const w = 0.14
  const h = 0.022
  return { page, x: Math.max(0, at.x - w / 2), y: Math.max(0, at.y - h / 2), w, h }
}

export function useSelection(
  pageSizes: PageSize[],
  pagesRef: React.RefObject<Map<number, PageNodes>>,
  textItemsRef: React.RefObject<Map<number, TextItem[]>>,
) {
  const dragRef = React.useRef<{ page: number; element: HTMLElement; current: Point; start: Point } | null>(
    null,
  )
  const [mode, setMode] = React.useState('text')
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [draftText, setDraftText] = React.useState('')
  const [pendingSelection, setPendingSelection] = React.useState<(Picked & { box: Rect }) | null>(null)
  /** What a click in point mode would mark, shown while hovering. */
  const [hover, setHover] = React.useState<(Placement & { snapped: boolean }) | null>(null)
  /** Last hovered position, so a still pointer stops recomputing. */
  const hoverAt = React.useRef({ page: 0, x: -1, y: -1 })
  /** The pointer gesture that paints text in point mode. */
  const swipeRef = React.useRef<Swipe | null>(null)
  /** What the swipe has covered so far, drawn as it grows. */
  const [paint, setPaint] = React.useState<Placement | null>(null)
  const [editing, setEditing] = React.useState<Edit | null>(null)
  /** The line boxes a drawn rectangle covers, or undefined for whitespace. */
  function snapRects(box: Rect & { page: number }) {
    const size = pageSizes[box.page - 1]
    if (size === undefined) return undefined
    const items = textItemsRef.current.get(box.page) ?? []
    const touched = boxesInRect(items, box, size.width, size.height)
    if (touched.length === 0) return undefined
    const lines = splitColumns(touched).flatMap((column) => mergeLineBoxes(column))
    return lines.length === 0 ? undefined : lines
  }

  /**
   * Take every text item the pointer passed over into the swipe.
   *
   * The gesture is painting, not spanning: dragging across a page picks up the
   * words the pointer touched, in whatever order they were crossed, the way a
   * highlighter behaves. Sampling the caret would skip words during a fast
   * drag, so the segment between the last position and this one is swept as a
   * rectangle.
   * @param swipe - the in-flight gesture.
   * @param at - the current position as a page fraction.
   */
  function paintSwipe(swipe: Swipe, at: Point) {
    const size = pageSizes[swipe.page - 1]
    if (size === undefined) return
    const items = textItemsRef.current.get(swipe.page) ?? []
    const from = swipe.last ?? at
    const sweep = {
      x: Math.min(from.x, at.x) - 0.004,
      y: Math.min(from.y, at.y) - 0.004,
      w: Math.abs(at.x - from.x) + 0.008,
      h: Math.abs(at.y - from.y) + 0.008,
    }
    for (const entry of itemsInRect(items, sweep, size.width, size.height)) {
      swipe.picked.add(entry.index)
      swipe.boxes.set(entry.index, entry.box)
    }
    swipe.last = at
    if (swipe.boxes.size === 0) return
    const merged = mergeLineBoxes([...swipe.boxes.values()])
    setPaint({ page: swipe.page, rects: merged })
  }

  /** The quote a swipe covers, read in document order. */
  function swipeQuote(swipe: Swipe) {
    const size = pageSizes[swipe.page - 1]
    const items = textItemsRef.current.get(swipe.page) ?? []
    if (size === undefined) return ''
    const picked = [...swipe.picked].sort((left, right) => left - right).map((index) => items[index])
    return joinText(picked, size.height).slice(0, 1000)
  }

  /** Leave annotate mode without marking anything. */
  function cancelTool() {
    swipeRef.current = null
    dragRef.current = null
    setPaint(null)
    globalThis.getSelection?.()?.removeAllRanges()
    setMode('text')
    setDraft(null)
    setHover(null)
    setEditing(null)
    setPendingSelection(null)
  }

  /** Start a marquee in annotate mode. */
  function onPointerDown(event: React.PointerEvent<HTMLDivElement>, page: number) {
    if ((mode !== 'box' && mode !== 'point') || event.button !== 0) return
    if (event.target instanceof HTMLElement && event.target.dataset.annotationId !== undefined) return
    // The page belongs to the tool while it is armed: the browser must not run
    // its own selection underneath ours.
    event.preventDefault()
    const element = event.currentTarget
    if (mode === 'point') {
      element.setPointerCapture?.(event.pointerId)
      setEditing(null)
      setDraft(null)
      const at = fractionOf(event, element)
      swipeRef.current = {
        page,
        element,
        from: { x: event.clientX, y: event.clientY },
        last: at,
        moved: 0,
        picked: new Set(),
        boxes: new Map(),
      }
      paintSwipe(swipeRef.current, at)
      return
    }
    const start = fractionOf(event, element)
    element.setPointerCapture?.(event.pointerId)
    dragRef.current = { page, start, current: start, element }
    setEditing(null)
    setDraft({ kind: 'area', page, x: start.x, y: start.y, w: 0, h: 0, live: true, rects: [] })
    setDraftText('')
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>, page: number) {
    const swipe = swipeRef.current
    if (swipe !== null) {
      const at = fractionOf(event, event.currentTarget)
      swipe.moved = Math.max(
        swipe.moved,
        Math.hypot(event.clientX - swipe.from.x, event.clientY - swipe.from.y),
      )
      paintSwipe(swipe, at)
      return
    }
    if (mode === 'point') {
      const element = event.currentTarget
      if (element === null || element === undefined) return
      const at = fractionOf(event, element)
      // A pixel of travel is noise; recomputing on it re-renders the panel
      // for nothing.
      const last = hoverAt.current
      if (last.page === page && Math.abs(last.x - at.x) < 0.004 && Math.abs(last.y - at.y) < 0.004) return
      hoverAt.current = { page, x: at.x, y: at.y }
      const box = pointBox(page, at)
      const clicked = snapRects(box)
      setHover({
        page,
        // Show exactly what a click would produce: the snapped words, or the
        // bare rectangle when the pointer is over whitespace.
        rects: clicked ?? [{ x: box.x, y: box.y, w: box.w, h: box.h }],
        snapped: clicked !== undefined,
      })
      return
    }
    const drag = dragRef.current
    if (!drag) return
    const point = fractionOf(event, drag.element)
    drag.current = point
    const box: Draft = {
      kind: 'area',
      page: drag.page,
      x: Math.min(drag.start.x, point.x),
      y: Math.min(drag.start.y, point.y),
      w: Math.abs(point.x - drag.start.x),
      h: Math.abs(point.y - drag.start.y),
      live: true,
      rects: [],
    }
    // Snap while dragging, not only on release: the marquee is a rubber band,
    // and what it will actually mark is the thing worth seeing. The work is one
    // pass over the page's text items, which is the same order as the render
    // the move already triggers.
    if (box.w >= 0.01 && box.h >= 0.005) box.rects = snapRects(box) ?? []
    setDraft(box)
  }

  function onPointerUp() {
    const swipe = swipeRef.current
    if (swipe !== null) {
      swipeRef.current = null
      setPaint(null)
      // Under a few pixels this was a click, not a swipe: mark the word.
      if (swipe.moved < 6) {
        const at = fractionOf({ clientX: swipe.from.x, clientY: swipe.from.y }, swipe.element)
        const box = pointBox(swipe.page, at)
        const snapped = snapRects(box)
        const size = pageSizes[swipe.page - 1]
        const items = textItemsRef.current.get(swipe.page) ?? []
        const quote = size ? textInRect(items, box, size.width, size.height).slice(0, 1000) : ''
        openDraftOn(
          {
            page: swipe.page,
            rects: snapped ?? [{ x: box.x, y: box.y, w: box.w, h: box.h }],
            quote,
          },
          'point',
        )
        setHover(null)
        setMode('text')
        return
      }
      const rects = mergeLineBoxes([...swipe.boxes.values()])
      openDraftOn(
        rects.length === 0 ? undefined : { page: swipe.page, rects, quote: swipeQuote(swipe) },
        'point',
      )
      setHover(null)
      setMode('text')
      return
    }
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    const point = drag.current
    const box: Draft = {
      kind: 'area',
      page: drag.page,
      x: Math.min(drag.start.x, point.x),
      y: Math.min(drag.start.y, point.y),
      w: Math.abs(point.x - drag.start.x),
      h: Math.abs(point.y - drag.start.y),
      live: false,
      rects: [],
      quote: '',
    }
    if (box.w < 0.01 || box.h < 0.005) {
      // In point mode a click is the gesture: mark a small area around it
      // and let the snap below widen it to the word or glyph underneath.
      if (mode === 'point') {
        Object.assign(box, pointBox(drag.page, drag.start))
      } else {
        setDraft(null)
        return
      }
    }
    box.selectionRect = { x: box.x, y: box.y, w: box.w, h: box.h }
    box.rects = [box.selectionRect]
    const size = pageSizes[box.page - 1]
    const items = textItemsRef.current.get(box.page) ?? []
    if (size !== undefined) {
      const coveredAll = textInRect(items, box, size.width, size.height)
      // Snapping must see the whole covered run: matching on a truncated
      // copy shrinks the mark to the first few hundred characters.
      const covered = coveredAll.slice(0, 1000)
      box.quote = covered
      // Snap the mark to the text it covers instead of keeping the raw
      // rectangle: the text is what the document actually says, and it is
      // what survives the next reflow.
      const snapped = snapRects(box)
      if (snapped !== undefined && snapped.length > 0) {
        box.rects = snapped
        const left = Math.min(...snapped.map((rect) => rect.x))
        const top = Math.min(...snapped.map((rect) => rect.y))
        const right = Math.max(...snapped.map((rect) => rect.x + rect.w))
        const bottom = Math.max(...snapped.map((rect) => rect.y + rect.h))
        box.x = left
        box.y = top
        box.w = right - left
        box.h = bottom - top
      }
    }
    box.originalSize = size
    setDraft(box)
    // The live preview has served its purpose; the saved mark takes over.
    setHover(null)
    // A box is a one-off tool: hand the page back to text selection.
    setMode('text')
  }

  /** Remember the current text selection so a button can annotate it. */
  function selectionData(page: number) {
    const entry = pagesRef.current.get(page)
    const selection = globalThis.getSelection?.()
    if (entry === undefined || selection === null || selection === undefined || selection.rangeCount === 0) {
      return undefined
    }
    const text = selection.toString().trim()
    if (text.length === 0) return undefined
    if (!entry.wrap) return undefined
    const host = entry.wrap.getBoundingClientRect()
    if (host.width === 0 || host.height === 0) return undefined
    const rects = []
    for (const rect of selection.getRangeAt(0).getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue
      rects.push({
        x: Math.min(1, Math.max(0, (rect.left - host.left) / host.width)),
        y: Math.min(1, Math.max(0, (rect.top - host.top) / host.height)),
        w: Math.min(1, rect.width / host.width),
        h: Math.min(1, rect.height / host.height),
      })
    }
    if (rects.length === 0) return undefined
    const left = Math.min(...rects.map((rect) => rect.x))
    const top = Math.min(...rects.map((rect) => rect.y))
    const right = Math.max(...rects.map((rect) => rect.x + rect.w))
    const bottom = Math.max(...rects.map((rect) => rect.y + rect.h))
    return {
      page,
      rects: rects.slice(0, 40),
      quote: text.slice(0, 1000),
      box: { x: left, y: top, w: right - left, h: bottom - top },
    }
  }

  function captureSelection(page: number) {
    setPendingSelection(selectionData(page) ?? null)
  }

  /** Open the composer for a region of text. */
  function openDraftOn(picked: Picked | undefined, kind: 'point' | 'text' = 'text') {
    if (picked === undefined) return
    const first = picked.rects[0]
    if (!first) return
    globalThis.getSelection?.()?.removeAllRanges()
    setDraftText('')
    setEditing(null)
    setDraft({
      kind,
      originalSize: pageSizes[picked.page - 1],
      page: picked.page,
      x: first.x,
      y: first.y,
      w: first.w,
      h: first.h,
      rects: picked.rects,
      quote: picked.quote,
      live: false,
    })
    setPendingSelection(null)
  }

  /** Turn the captured selection into an annotation draft. */
  function annotatePendingSelection() {
    openDraftOn(pendingSelection ?? undefined)
  }
  React.useEffect(() => {
    if (mode === 'point') return
    setHover(null)
    // Leaving point mode mid-swipe must not leave the page half selected.
    if (swipeRef.current !== null) swipeRef.current = null
    setPaint(null)
  }, [mode])
  return {
    mode,
    setMode,
    draft,
    setDraft,
    draftText,
    setDraftText,
    editing,
    setEditing,
    hover,
    setHover,
    paint,
    pendingSelection,
    setPendingSelection,
    cancelTool,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    captureSelection,
    annotatePendingSelection,
  }
}
