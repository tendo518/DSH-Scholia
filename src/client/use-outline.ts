import * as React from 'react'
import type { PdfDocument, Bookmark, OutlineItem } from './types.js'

export function useOutline(doc: PdfDocument | null) {
  /** Flattened PDF bookmarks: title, target page, nesting depth. */
  const [outline, setOutline] = React.useState<OutlineItem[]>([])
  /** The numbers printed on the pages (`iv`, `A-3`), when the file declares them. */
  const [pageLabels, setPageLabels] = React.useState<string[] | null>(null)
  /** Read the PDF's own bookmarks, flattening them with their depth. */
  React.useEffect(() => {
    if (doc === null) {
      setOutline([])
      setPageLabels(null)
      return
    }
    let cancelled = false
    // `/PageLabels` is separate from the physical page order: a paper numbers
    // its front matter `i, ii, iii` and its body from 1, and the preview should
    // show what the reader sees.
    doc
      .getPageLabels?.()
      .then((labels) => {
        if (cancelled) return
        setPageLabels(Array.isArray(labels) && labels.length > 0 ? labels : null)
      })
      .catch(() => {
        if (!cancelled) setPageLabels(null)
      })
    ;(async () => {
      const flat: OutlineItem[] = []
      const resolvePage = async (dest: unknown) => {
        try {
          const target = typeof dest === 'string' ? await doc.getDestination(dest) : dest
          const ref = Array.isArray(target) ? target[0] : undefined
          if (ref === undefined || ref === null) return undefined
          if (typeof ref === 'number') return ref + 1
          const index = await doc.getPageIndex(ref)
          return index + 1
        } catch {
          return undefined
        }
      }
      const walk = async (items: Bookmark[] | null, depth: number) => {
        for (const item of items ?? []) {
          const title = typeof item?.title === 'string' ? item.title.trim() : ''
          flat.push({ title: title.length > 0 ? title : '—', page: await resolvePage(item?.dest), depth })
          if (Array.isArray(item?.items) && item.items.length > 0) await walk(item.items, depth + 1)
        }
      }
      try {
        await walk(await doc.getOutline(), 0)
      } catch {
        // A document without readable bookmarks simply has no outline.
      }
      if (!cancelled) setOutline(flat)
    })()
    return () => {
      cancelled = true
    }
  }, [doc])
  return { outline, pageLabels }
}
