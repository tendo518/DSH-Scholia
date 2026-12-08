import { DocumentError } from './errors.js'

export const MAX_RENDER_PAGES = 12

/**
 * Parse a page selector such as `1-3,5`.
 * @param selector - the selector text, or undefined for every page.
 * @param pageCount - total pages available.
 * @returns the selected 1-based page numbers in ascending order.
 */
export function selectPages(selector: string | undefined, pageCount: number) {
  const all = Array.from({ length: pageCount }, (_, index) => index + 1)
  if (typeof selector !== 'string' || selector.trim().length === 0) return all
  const wanted = new Set<number>()
  for (const part of selector.split(',')) {
    const piece = part.trim()
    if (piece.length === 0) continue
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(piece)
    if (range !== null) {
      const from = Number(range[1])
      const to = Number(range[2])
      for (
        let page = Math.max(1, Math.min(from, to));
        page <= Math.min(pageCount, Math.max(from, to));
        page += 1
      )
        wanted.add(page)
      continue
    }
    if (/^\d+$/.test(piece)) wanted.add(Number(piece))
  }
  return all.filter((page) => wanted.has(page))
}

export function renderPages(selector: string | undefined, pageCount: number) {
  const pages = selectPages(selector, pageCount)
  if (pages.length === 0) {
    throw new DocumentError(
      'doc_render/page-not-found',
      `No pages match "${selector ?? ''}" in this ${pageCount}-page document.`,
    )
  }
  return pages.slice(0, MAX_RENDER_PAGES)
}
