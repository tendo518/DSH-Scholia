import * as React from 'react'
import type { PdfDocument, TextItem, FindHandlers, MatchCounts } from './types.js'
import { createFinder, loadPdfViewer } from './pdf.js'
/** Name of the CSS highlight group used for search hits. */
const FIND_HIGHLIGHT = 'scholia-find'

export function useSearch(
  doc: PdfDocument | null,
  spanRef: React.RefObject<Map<number, { items: TextItem[]; divs: HTMLElement[] }>>,
  textLayerVersion: number,
  goToPage: (page: number) => void,
  onError: (error: unknown) => void,
) {
  /** Search: the find controller, its query, and what it reported. */
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [searchText, setSearchText] = React.useState('')
  const [searchCount, setSearchCount] = React.useState<(MatchCounts & { state: number | null }) | null>(null)
  const findByPage = React.useRef<ReturnType<typeof createFinder> | null>(null)
  /**
   * The callbacks the finder needs, read through a ref.
   *
   * They are rebuilt on every render, so putting them in the effect's
   * dependencies would rerun it on every render. When the viewer module could
   * not be loaded that rerun also reported the failure again — a new notice
   * object, a new render, another attempt: an endless loop that froze the app.
   * The effect therefore depends on the document alone and reads the handlers
   * from here.
   */
  const findHandlers = React.useRef<FindHandlers & { goTo?(page: number): void }>({})
  findHandlers.current = {
    onState: (state, counts) => {
      setSearchCount({ state, current: counts?.current ?? 0, total: counts?.total ?? 0 })
    },
    onPage: (page) => {
      findHandlers.current.goTo?.(page)
    },
    goTo: (page) => goToPage(page),
  }

  /** Build the find controller once a document is open. */
  React.useEffect(() => {
    findByPage.current = null
    setSearchCount(null)
    if (doc === null) return
    let cancelled = false
    let reported = false
    ;(async () => {
      try {
        const viewer = await loadPdfViewer()
        if (cancelled) return
        findByPage.current = createFinder(viewer, doc, findHandlers.current)
      } catch (failure) {
        if (cancelled || reported) return
        reported = true
        onError(failure)
      }
    })()
    return () => {
      cancelled = true
      try {
        findByPage.current?.close()
      } catch {
        // Closing a half-built finder is not worth reporting.
      }
      findByPage.current = null
      globalThis.CSS?.highlights?.delete(FIND_HIGHLIGHT)
    }
  }, [doc, onError])

  /**
   * Paint the current matches onto the text layer.
   *
   * A match is a character range, not a text item: PDF text arrives in runs
   * that can be a whole line, so marking the run would highlight the sentence
   * around the hit. The ranges are handed to the browser's own highlight
   * registry, which paints exactly the characters given and leaves the text
   * layer's DOM alone.
   */
  const paintMatches = React.useCallback(() => {
    const highlights = globalThis.CSS?.highlights
    if (highlights === undefined) return
    highlights.delete(FIND_HIGHLIGHT)
    const finder = findByPage.current
    const perPage = finder?.controller?.pageMatches ?? []
    const lengths = finder?.controller?.pageMatchesLength ?? []
    const ranges = []
    for (const [page, entry] of spanRef.current) {
      const matches = perPage[page - 1] ?? []
      const sizes = lengths[page - 1] ?? []
      // Offsets live in the concatenated text of the page's items, which is the
      // order the spans were built in.
      const offsets = []
      let offset = 0
      for (const item of entry.items) {
        offsets.push(offset)
        offset += typeof item?.str === 'string' ? item.str.length : 0
      }
      for (let index = 0; index < matches.length; index += 1) {
        const from = matches[index]
        const to = from + (sizes[index] ?? 0)
        for (let item = 0; item < entry.items.length; item += 1) {
          const itemStart = offsets[item]
          const itemLength = entry.items[item]?.str?.length ?? 0
          const itemEnd = itemStart + itemLength
          if (itemEnd <= from || itemStart >= to) continue
          const node = entry.divs[item]?.firstChild
          if (node === null || node === undefined || node.nodeType !== 3) continue
          const begin = Math.max(0, from - itemStart)
          const finish = Math.min(itemLength, to - itemStart)
          if (finish <= begin) continue
          const range = globalThis.document.createRange()
          range.setStart(node, begin)
          range.setEnd(node, finish)
          ranges.push(range)
        }
      }
    }
    if (ranges.length === 0) return
    const highlight = new globalThis.Highlight()
    for (const range of ranges) highlight.add(range)
    highlights.set(FIND_HIGHLIGHT, highlight)
  }, [])

  React.useEffect(() => {
    paintMatches()
  }, [searchCount, paintMatches, textLayerVersion])
  /** Close the find bar and drop its matches. */
  function closeSearch() {
    setSearchOpen(false)
    setSearchText('')
    findByPage.current?.close()
    globalThis.CSS?.highlights?.delete(FIND_HIGHLIGHT)
  }
  return { searchOpen, setSearchOpen, searchText, setSearchText, searchCount, findByPage, closeSearch }
}
