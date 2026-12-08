import * as React from 'react'
import type { PageSize } from '../shared/document.js'
import { loadPdfjs } from './pdf.js'
import type { PdfDocument, PageNodes, TextItem, PdfTask, TextLayer } from './types.js'

/** Highest device scale used for page canvases. */
const MAX_SCALE = 3
/** Ceiling per page canvas, about 24 MB of RGBA — ten pages of a paper. */
const MAX_PAGE_PIXELS = 6_000_000

export function previewPageWidth(width: number, zoom: number) {
  return Math.max(120, (width - 24) * zoom)
}

interface Options {
  doc: PdfDocument | null
  pageSizes: PageSize[]
  pagesRef: React.RefObject<Map<number, PageNodes>>
  width: number
  zoom: number
  visibleRange: { first: number; last: number }
  visiblePage: number
  onError(error: unknown): void
}
export function usePageRenderer({
  doc,
  pageSizes,
  pagesRef,
  width,
  zoom,
  visibleRange,
  visiblePage,
  onError,
}: Options) {
  const textItemsRef = React.useMemo(() => ({ current: new Map<number, TextItem[]>() }), [doc])
  const renderRef = React.useRef(new Map<number, { renderTask: PdfTask; textLayer?: TextLayer }>())
  /** Bitmap cache order, oldest first; eviction follows pdf.js's buffer. */
  const bufferOrder = React.useRef<number[]>([])
  /** Bumped when the text layer is rebuilt, so hits can be repainted. */
  const [textLayerVersion, setTextLayerVersion] = React.useState(0)
  /** Which pages currently own a bitmap, and at what scale. */
  const renderedRef = React.useRef(new Map<number, { cssWidth: number; ratio: number }>())
  /** Text spans per page, for marking search hits. */
  const spanRef = React.useRef(new Map<number, { items: TextItem[]; divs: HTMLElement[] }>())
  /** A rebuilt pane, or a different document, invalidates both caches. */
  React.useEffect(() => {
    renderedRef.current.clear()
    spanRef.current.clear()
    bufferOrder.current = []
  }, [doc])

  /** Draw the pages near the reader, releasing the rest. */
  React.useEffect(() => {
    if (doc === null || width === 0 || pageSizes.length === 0) return
    let cancelled = false
    const started: number[] = []
    ;(async () => {
      let pdfjs
      try {
        pdfjs = await loadPdfjs()
      } catch (failure) {
        if (!cancelled) onError(failure)
        return
      }
      const ratio = Math.min(MAX_SCALE, globalThis.devicePixelRatio ?? 1)
      const cssWidth = previewPageWidth(width, zoom)

      // Only the pages on screen are drawn here; the cache below decides what
      // stays alive around them. pdf.js does the same: a geometric visible set
      // for drawing, and a page buffer of `max(10, 2 * visible + 1)` for what
      // to keep, evicted oldest first with the visible pages protected.
      const wanted = []
      for (let page = visibleRange.first; page <= visibleRange.last; page += 1) wanted.push(page)
      if (wanted.length === 0) wanted.push(visiblePage)
      // Two pages of runway in the reading direction: pdf.js keeps rendering
      // queued pages when it goes idle, and a short page costs little to have
      // ready before the reader arrives.
      for (let ahead = 1; ahead <= 2; ahead += 1) {
        const page = visibleRange.last + ahead
        if (page <= doc.numPages) wanted.push(page)
      }

      for (const index of wanted) {
        if (cancelled) break
        // Pages ahead of the viewport are a courtesy; drawing them in the same
        // pass makes scrolling stutter. They wait for an idle slot instead.
        if (index > visibleRange.last) {
          await new Promise<void>((done) => {
            const idle = globalThis.requestIdleCallback
            if (typeof idle === 'function') idle(() => done(), { timeout: 600 })
            else globalThis.setTimeout(done, 60)
          })
          if (cancelled) break
        }
        const entry = pagesRef.current.get(index)
        const done = renderedRef.current.get(index)
        if (!entry?.wrap || !entry.canvas || !entry.text) continue
        // Same bitmap, same scale: scrolling back and forth must not redraw.
        if (done !== undefined && done.cssWidth === cssWidth && done.ratio === ratio) continue
        const base = pageSizes[index - 1]
        const viewportScale = cssWidth / base.width
        try {
          const page = await doc.getPage(index)
          if (cancelled) return

          // A canvas may only host one render at a time, so a previous
          // pass on this page is cancelled before anything touches it.
          const previous = renderRef.current.get(index)
          if (previous !== undefined) {
            try {
              previous.renderTask?.cancel()
            } catch {
              // Already settled.
            }
            try {
              previous.textLayer?.cancel?.()
            } catch {
              // Already settled.
            }
            renderRef.current.delete(index)
          }

          const viewport = page.getViewport({ scale: viewportScale })
          const canvas = entry.canvas
          // Rasterising at `ratio` and then multiplying by the device ratio
          // again squared the cost: one page at full zoom reached a hundred
          // million pixels and took the renderer down. The budget below is
          // the ceiling, so zooming trades sharpness for memory instead.
          const output = Math.max(
            0.5,
            Math.min(ratio, Math.sqrt(MAX_PAGE_PIXELS / Math.max(1, viewport.width * viewport.height))),
          )
          // Resizing clears the bitmap. A canceled zoom must not leave the old
          // scale marked ready after its bitmap and text spans were replaced.
          renderedRef.current.delete(index)
          spanRef.current.delete(index)
          canvas.width = Math.max(1, Math.floor(viewport.width * output))
          canvas.height = Math.max(1, Math.floor(viewport.height * output))
          const context = canvas.getContext('2d', { alpha: false })
          if (context === null) continue

          const layer = entry.text
          layer.replaceChildren()
          layer.style.setProperty('--total-scale-factor', String(viewport.scale))
          const renderTask = page.render({
            canvasContext: context,
            viewport,
            transform: output === 1 ? undefined : [output, 0, 0, output, 0, 0],
          })
          // Register the task before any further await, so a cleanup that
          // lands mid-flight can still cancel it.
          renderRef.current.set(index, { renderTask })
          started.push(index)

          await renderTask.promise
          if (cancelled) return

          const textContent = await page.getTextContent()
          if (cancelled) return
          textItemsRef.current.set(index, textContent.items ?? [])
          const textLayer = new pdfjs.TextLayer({
            textContentSource: textContent,
            container: layer,
            viewport,
          })
          renderRef.current.set(index, { renderTask, textLayer })
          await textLayer.render()
          if (!cancelled) {
            spanRef.current.set(index, {
              items: textItemsRef.current.get(index) ?? [],
              divs: textLayer.textDivs ?? [],
            })
            renderedRef.current.set(index, { cssWidth, ratio })
            bufferOrder.current = bufferOrder.current.filter((page) => page !== index)
            bufferOrder.current.push(index)
          }
        } catch (failure) {
          if (!cancelled && !(failure instanceof Error && failure.name === 'RenderingCancelledException')) {
            onError(failure)
          }
        }
      }
      if (cancelled) return

      // Keep a window of pages alive around the visible ones. Slides are short
      // pages and scrolling crosses several of them, so the buffer is what
      // makes scrolling back cheap; the visible pages themselves are never
      // evicted, which is the `idsToKeep` argument pdf.js passes to its buffer.
      const onScreen = new Set<number>()
      for (let page = visibleRange.first; page <= visibleRange.last; page += 1) onScreen.add(page)
      const bufferSize = Math.max(10, 2 * onScreen.size + 1)
      for (const page of [...bufferOrder.current]) {
        if (bufferOrder.current.length <= bufferSize) break
        if (onScreen.has(page)) continue
        const entry = pagesRef.current.get(page)
        if (entry?.canvas !== undefined) {
          entry.canvas.width = 0
          entry.canvas.height = 0
        }
        if (entry?.text !== undefined) entry.text.replaceChildren()
        spanRef.current.delete(page)
        renderedRef.current.delete(page)
        bufferOrder.current = bufferOrder.current.filter((item) => item !== page)
      }

      // The text layer was rebuilt, so any search hits belong to stale nodes.
      if (!cancelled) setTextLayerVersion((version) => version + 1)
    })()
    return () => {
      cancelled = true
      for (const index of started) {
        const entry = renderRef.current.get(index)
        if (entry === undefined) continue
        try {
          entry.renderTask?.cancel()
        } catch {
          // Already settled.
        }
        try {
          entry.textLayer?.cancel?.()
        } catch {
          // Already settled.
        }
        renderRef.current.delete(index)
      }
    }
  }, [doc, pageSizes, width, zoom, visibleRange, visiblePage, onError, pagesRef, textItemsRef])
  return { textItemsRef, spanRef, textLayerVersion }
}
