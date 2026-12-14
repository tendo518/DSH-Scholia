import * as React from 'react'
import type { PageSize } from '../shared/document.js'
import { loadPdfjs } from './pdf.js'
import type { PdfDocument, PageNodes, TextItem, PdfTask, TextLayer } from './types.js'

/** Highest device scale used for page canvases. */
const MAX_SCALE = 3
/** Ceiling per page canvas, about 24 MB of RGBA — ten pages of a paper. */
const MAX_PAGE_PIXELS = 6_000_000

function previewPageWidth(width: number, zoom: number) {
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
  /** Bitmap cache order, oldest first; eviction follows pdf.js's buffer. */
  const bufferOrder = React.useRef<number[]>([])
  /** Bumped when the text layer is rebuilt, so hits can be repainted. */
  const [textLayerVersion, setTextLayerVersion] = React.useState(0)
  /** Which pages currently own a bitmap, and at what scale. */
  const renderedRef = React.useRef(new Map<number, { cssWidth: number; ratio: number }>())
  /** Text spans per page, for marking search hits. */
  const spanRef = React.useRef(new Map<number, { items: TextItem[]; divs: HTMLElement[] }>())
  /** Page elements can be reused when a different PDF is loaded. */
  React.useEffect(() => {
    for (const index of bufferOrder.current) {
      const entry = pagesRef.current.get(index)
      entry?.bitmap?.replaceChildren()
      entry?.text?.replaceChildren()
    }
    renderedRef.current.clear()
    spanRef.current.clear()
    bufferOrder.current = []
  }, [doc, pagesRef])

  /** Draw the pages near the reader, releasing the rest. */
  React.useEffect(() => {
    if (doc === null || width === 0 || pageSizes.length === 0) return
    let cancelled = false
    let renderTask: PdfTask | undefined
    let textLayer: TextLayer | undefined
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
        const base = pageSizes[index - 1]
        if (!entry?.bitmap || !entry.text || !base) continue
        const { bitmap, text: layer } = entry
        const done = renderedRef.current.get(index)
        const needsBitmap = done?.cssWidth !== cssWidth || done.ratio !== ratio
        const needsText = !spanRef.current.has(index)
        if (!needsBitmap && !needsText) continue
        try {
          const page = await doc.getPage(index)
          if (cancelled) return
          const viewport = page.getViewport({ scale: cssWidth / base.width })

          if (needsBitmap) {
            // Render into a detached canvas. The displayed image stays usable
            // at its CSS size until the replacement has finished rendering.
            const canvas = bitmap.ownerDocument.createElement('canvas')
            const output = Math.max(
              0.5,
              Math.min(ratio, Math.sqrt(MAX_PAGE_PIXELS / Math.max(1, viewport.width * viewport.height))),
            )
            canvas.width = Math.max(1, Math.floor(viewport.width * output))
            canvas.height = Math.max(1, Math.floor(viewport.height * output))
            const context = canvas.getContext('2d', { alpha: false })
            if (context === null) continue
            renderTask = page.render({
              canvasContext: context,
              viewport,
              transform: output === 1 ? undefined : [output, 0, 0, output, 0, 0],
            })
            await renderTask.promise
            renderTask = undefined
            if (cancelled) return
            bitmap.replaceChildren(canvas)
            renderedRef.current.set(index, { cssWidth, ratio })
            bufferOrder.current = bufferOrder.current.filter((page) => page !== index)
            bufferOrder.current.push(index)
          }

          // PDF.js stores span positions as percentages and font sizes in PDF
          // units. CSS scales them with the page, including existing selections.
          if (needsText) {
            const textContent = await page.getTextContent()
            if (cancelled) return
            layer.replaceChildren()
            textLayer = new pdfjs.TextLayer({ textContentSource: textContent, container: layer, viewport })
            await textLayer.render()
            if (cancelled) return
            const items = textContent.items ?? []
            textItemsRef.current.set(index, items)
            spanRef.current.set(index, { items, divs: textLayer.textDivs ?? [] })
            textLayer = undefined
            setTextLayerVersion((version) => version + 1)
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
        entry?.bitmap?.replaceChildren()
        entry?.text?.replaceChildren()
        if (spanRef.current.delete(page)) setTextLayerVersion((version) => version + 1)
        renderedRef.current.delete(page)
        bufferOrder.current = bufferOrder.current.filter((item) => item !== page)
      }
    })()
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [doc, pageSizes, width, zoom, visibleRange, visiblePage, onError, pagesRef, textItemsRef])
  return { textItemsRef, spanRef, textLayerVersion }
}
