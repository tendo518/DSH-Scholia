import type { Annotation, PageSize, Placement, Rect } from '../shared/document.js'
import type { TextItem, Point } from './types.js'

/**
 * Collapse per-item boxes into one box per text line.
 *
 * The text layer emits a box per run, so a paragraph arrives as dozens of
 * overlapping rectangles; drawing them individually looks like a grid rather
 * than a selection.
 * @param boxes - rectangles in page fractions.
 * @returns one rectangle per line, in reading order.
 */
export function mergeLineBoxes(boxes: Rect[]) {
  const ordered = boxes
    .filter((box) => box.w > 0 && box.h > 0)
    .slice()
    .sort((left, right) => left.y + left.h / 2 - (right.y + right.h / 2))
  const lines: { centre: number; height: number; box: Rect }[] = []
  for (const box of ordered) {
    const centre = box.y + box.h / 2
    const line = lines.find((entry) => Math.abs(entry.centre - centre) < entry.height * 0.5)
    if (line === undefined) {
      lines.push({ centre, height: box.h, box: { ...box } })
      continue
    }
    const left = Math.min(line.box.x, box.x)
    const right = Math.max(line.box.x + line.box.w, box.x + box.w)
    const top = Math.min(line.box.y, box.y)
    const bottom = Math.max(line.box.y + line.box.h, box.y + box.h)
    line.box = { x: left, y: top, w: right - left, h: bottom - top }
    line.height = Math.max(line.height, box.h)
  }
  return lines.map((line) => line.box).sort((left, right) => left.y - right.y || left.x - right.x)
}

/**
 * Split touched text into columns.
 *
 * A two-column page puts unrelated sentences at the same height, so merging by
 * baseline alone glues them into one wide bar. Clustering the boxes by their
 * horizontal centre recovers the columns, and each column keeps its own
 * reading order.
 * @param boxes - boxes in page fractions.
 * @returns the boxes grouped by column, left to right.
 */
export function splitColumns(boxes: Rect[]) {
  if (boxes.length < 4) return [boxes]
  // Cluster on the left edge: text in a column shares a margin, while item
  // centres drift with line length and would split a justified paragraph.
  const centre = (box: Rect) => box.x
  let left = boxes.reduce((low, box) => Math.min(low, centre(box)), 1)
  let right = boxes.reduce((high, box) => Math.max(high, centre(box)), 0)
  let first = []
  let second = []
  for (let round = 0; round < 8; round += 1) {
    first = []
    second = []
    for (const box of boxes) {
      const at = centre(box)
      if (Math.abs(at - left) <= Math.abs(at - right)) first.push(box)
      else second.push(box)
    }
    if (first.length === 0 || second.length === 0) return [boxes]
    left = first.reduce((sum, box) => sum + centre(box), 0) / first.length
    right = second.reduce((sum, box) => sum + centre(box), 0) / second.length
  }
  // Without a real gutter the page is single-column, and splitting would
  // fabricate a boundary that does not exist.
  if (Math.abs(right - left) < 0.18) return [boxes]
  return left <= right ? [first, second] : [second, first]
}

/**
 * Collect the boxes of every text item a rectangle touches.
 *
 * Unlike a text search this needs no reading order, so it also works when a
 * marquee spans two columns of a page whose content stream is column-major.
 * @param items - pdf.js text items for the page.
 * @param rect - x, y, w, h as page fractions.
 * @param width - page width in typst points.
 * @param height - page height in typst points.
 * @returns one rectangle per touched item, in page fractions.
 */
export function itemsInRect(items: TextItem[], rect: Rect, width: number, height: number) {
  if (width <= 0 || height <= 0) return []
  const found = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const matrix = item?.transform
    if (!Array.isArray(matrix) || matrix.length < 6) continue
    const fontHeight = Math.hypot(matrix[2], matrix[3])
    const boxWidth = typeof item.width === 'number' ? item.width : 0
    if (!(fontHeight > 0) || !(boxWidth > 0)) continue
    const left = matrix[4] / width
    const right = left + boxWidth / width
    const bottom = (height - matrix[5]) / height
    const top = bottom - fontHeight / height
    if (left >= rect.x + rect.w || right <= rect.x) continue
    if (top >= rect.y + rect.h || bottom <= rect.y) continue
    found.push({ index, box: { x: left, y: top, w: right - left, h: fontHeight / height } })
  }
  return found
}

/** The boxes of every text item a rectangle touches. */
export function boxesInRect(items: TextItem[], rect: Rect, width: number, height: number) {
  return itemsInRect(items, rect, width, height).map((entry) => entry.box)
}

/**
 * Join text items the way a reader would read them.
 *
 * A PDF stores text as positioned runs, not sentences: a word broken across a
 * line arrives as `exam-` then `ple`, and a wrapped word arrives with no
 * separator at all. Joining verbatim leaks those artefacts into the quote an
 * agent has to reason about, so line breaks are turned into a space and a
 * trailing hyphen is treated as the typesetting break it is.
 * @param items - text items in content order.
 * @param height - page height in typst points.
 * @returns the joined text, whitespace-collapsed.
 */
export function joinText(items: TextItem[], height: number) {
  let text = ''
  let previousBottom: number | undefined
  let previousHeight = 0
  for (const item of items) {
    const str = typeof item?.str === 'string' ? item.str : ''
    const matrix = item?.transform
    if (str.length === 0 || !Array.isArray(matrix) || matrix.length < 6) continue
    const fontHeight = Math.hypot(matrix[2], matrix[3])
    if (!(fontHeight > 0) || height <= 0) continue
    const bottom = (height - matrix[5]) / height
    if (text.length > 0 && previousBottom !== undefined) {
      const newLine = Math.abs(bottom! - previousBottom) > Math.max(previousHeight, fontHeight / height) * 0.4
      const endsSpace = /\s$/.test(text)
      const startsSpace = /^\s/.test(str)
      if (newLine) {
        if (!startsSpace && /[-\u2010\u2011]$/.test(text)) {
          // Hyphenation: the hyphen marks the line break, not the word.
          text = text.slice(0, -1)
        } else if (!endsSpace && !startsSpace) {
          text += ' '
        }
      }
    }
    text += str
    previousBottom = bottom
    previousHeight = fontHeight / height
  }
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Collect the text covered by a rectangle.
 *
 * A box carries no selection, so its rectangle would be its only anchor — and
 * a rectangle stops meaning anything the moment the document reflows. Reading
 * the text underneath gives the box the same durable anchor a selection has.
 * @param items - pdf.js text items for the page.
 * @param rect - x, y, w, h as page fractions.
 * @param width - page width in typst points.
 * @param height - page height in typst points.
 * @returns the covered text, whitespace-normalised.
 */
export function textInRect(items: TextItem[], rect: Rect, width: number, height: number) {
  const touched = itemsInRect(items, rect, width, height).map(({ index }) => items[index])
  return joinText(touched, height)
}

/**
 * The flattened text of one page, with the item ranges that produced it.
 *
 * Flattening is the expensive half of finding a quote: it walks every item and
 * rebuilds the string. Marks are re-found after every rebuild, and several of
 * them usually share a page, so the result is memoised per item array — pages
 * become the outer loop instead of marks.
 * @param items - the page's text items.
 * @param height - page height in points.
 * @returns the joined text and one span per item.
 */
function flattenPage(items: TextItem[], height: number) {
  const cached = PAGE_TEXT_CACHE.get(items)
  if (cached !== undefined && cached.height === height) return cached
  let text = ''
  const spans = []
  let previousBottom: number | undefined
  let previousHeight = 0
  for (const item of items) {
    const raw = typeof item?.str === 'string' ? item.str : ''
    const matrix = item?.transform
    const usable = raw.length > 0 && Array.isArray(matrix) && matrix.length >= 6
    const fontHeight = usable ? Math.hypot(matrix[2], matrix[3]) : 0
    const bottom = usable && height > 0 ? (height - matrix[5]) / height : previousBottom
    if (usable && text.length > 0 && previousBottom !== undefined) {
      const newLine = Math.abs(bottom! - previousBottom) > Math.max(previousHeight, fontHeight / height) * 0.4
      const endsSpace = /\s$/.test(text)
      const startsSpace = /^\s/.test(raw)
      if (newLine) {
        if (!startsSpace && /[-\u2010\u2011]$/.test(text)) text = text.slice(0, -1)
        else if (!endsSpace && !startsSpace) text += ' '
      }
    }
    spans.push({ start: text.length, end: text.length + raw.length, item })
    text += raw
    if (usable) {
      previousBottom = bottom
      previousHeight = fontHeight / height
    }
  }
  const flat = { text, spans, height }
  PAGE_TEXT_CACHE.set(items, flat)
  return flat
}

/** Flattened page text, keyed by the item array it came from. */
const PAGE_TEXT_CACHE = new WeakMap<
  TextItem[],
  { text: string; height: number; spans: { start: number; end: number; item: TextItem }[] }
>()

/**
 * Find a quote inside one page's text items and return its boxes.
 *
 * The annotated rectangle is only valid for the layout it was drawn on. When the
 * document is recompiled the text may move, so the quote — not the
 * coordinates — is the durable anchor, and this recovers the new position.
 * @param items - pdf.js text items for the page.
 * @param quote - the text the user selected.
 * @param width - page width in typst points.
 * @param height - page height in typst points.
 * @returns each match as rectangles in page fractions.
 */
export function* findQuoteMatches(items: TextItem[], quote: string, width: number, height: number) {
  const needle = String(quote ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (needle.length === 0 || width <= 0 || height <= 0) return undefined
  const { text } = flattenPage(items, height)

  const body = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
  const pattern = new RegExp(body, 'g')

  const boxesAt = quoteBoxes(items, width, height)
  for (const match of text.matchAll(pattern)) {
    const boxes = boxesAt(match.index, match.index + match[0].length)
    if (boxes) yield boxes
  }
}

export function* findFuzzyQuoteMatches(items: TextItem[], quote: string, width: number, height: number) {
  const { text } = flattenPage(items, height)
  const boxesAt = quoteBoxes(items, width, height)
  for (const match of fuzzyQuoteSpans(text, quote)) {
    const rects = boxesAt(match.start, match.end)
    if (rects) yield { rects, edits: match.edits }
  }
}

function quoteBoxes(items: TextItem[], width: number, height: number) {
  const { spans } = flattenPage(items, height)
  // Matches arrive in text order. A span ending before this match can be skipped for every later one.
  let firstSpan = 0
  return (from: number, to: number) => {
    while (firstSpan < spans.length && spans[firstSpan].end <= from) firstSpan++
    const boxes = []
    for (let index = firstSpan; index < spans.length; index++) {
      const span = spans[index]
      if (span.start === span.end) continue
      if (span.start >= to) break
      const matrix = span.item?.transform
      if (!Array.isArray(matrix) || matrix.length < 6) continue
      const fontHeight = Math.hypot(matrix[2], matrix[3])
      const boxWidth = typeof span.item.width === 'number' ? span.item.width : 0
      if (!(fontHeight > 0) || !(boxWidth > 0)) continue
      boxes.push({
        x: Math.min(1, Math.max(0, matrix[4] / width)),
        y: Math.min(1, Math.max(0, (height - matrix[5] - fontHeight) / height)),
        w: Math.min(1, boxWidth / width),
        h: Math.min(1, fontHeight / height),
      })
    }
    return boxes.length === 0 ? undefined : boxes
  }
}

/** Choose the match nearest to the prior position when relocating a mark. */
export function findQuoteRects(
  items: TextItem[],
  quote: string,
  width: number,
  height: number,
  near?: Point,
) {
  let best
  let bestDistance = Number.POSITIVE_INFINITY
  for (const boxes of findQuoteMatches(items, quote, width, height)) {
    if (near === undefined) return mergeLineBoxes(boxes).slice(0, 120)
    let sumX = 0
    let sumY = 0
    for (const box of boxes) {
      sumX += box.x + box.w / 2
      sumY += box.y + box.h / 2
    }
    const distance = Math.hypot(sumX / boxes.length - near.x, sumY / boxes.length - near.y)
    if (distance < bestDistance) {
      bestDistance = distance
      best = boxes
    }
  }
  return best === undefined ? undefined : mergeLineBoxes(best).slice(0, 120)
}

/** Resolve an old annotation against all pages of the opened PDF. */
export async function relocateAnnotation(
  entry: Annotation,
  pageSizes: PageSize[],
  itemsFor: (page: number) => Promise<TextItem[]>,
  signal: AbortSignal,
): Promise<Placement | null> {
  if (!entry.quote?.trim()) return null
  const old = entry.rects?.[0] ?? entry
  const distance = (rects: Placement['rects']) =>
    Math.min(
      ...rects.map((rect) =>
        Math.hypot(rect.x + rect.w / 2 - old.x - old.w / 2, rect.y + rect.h / 2 - old.y - old.h / 2),
      ),
    )
  const exact: Placement[] = []
  const fuzzy: (Placement & { edits: number })[] = []
  const pages = pageSizes
    .map((_, index) => index + 1)
    .sort((a, b) => Math.abs(a - entry.page) - Math.abs(b - entry.page))
  for (const page of pages) {
    const { width, height } = pageSizes[page - 1]
    const items = await itemsFor(page)
    signal.throwIfAborted()
    const matches = Array.from(findQuoteMatches(items, entry.quote, width, height), (rects) => ({
      page,
      rects,
    }))
    if (page === entry.page) {
      const nearby = matches.filter(({ rects }) => distance(rects) < 0.04)
      if (nearby.length === 1) return nearby[0]
    }
    exact.push(...matches)
  }
  if (exact.length > 0) return exact.length === 1 ? exact[0] : null

  for (const page of pages) {
    const { width, height } = pageSizes[page - 1]
    const items = await itemsFor(page)
    signal.throwIfAborted()
    for (const match of findFuzzyQuoteMatches(items, entry.quote, width, height))
      fuzzy.push({ page, ...match })
  }
  fuzzy.sort((a, b) => a.edits - b.edits)
  const [best, alternative] = fuzzy
  if (!best || alternative?.edits === best.edits) return null
  return { page: best.page, rects: best.rects }
}

interface TextMatch {
  start: number
  end: number
  edits: number
}

function normalized(text: string) {
  let value = ''
  const offsets: number[] = []
  let offset = 0
  for (const character of text) {
    const letters = character
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
    value += letters
    for (let index = 0; index < letters.length; index++) offsets.push(offset)
    offset += character.length
  }
  return { value, offsets }
}

/** Find spans with a small edit distance after folding case, spacing and punctuation. */
function* fuzzyQuoteSpans(text: string, quote: string): Generator<TextMatch> {
  const needle = normalized(quote).value
  if (needle.length < 8) return
  const { value, offsets } = normalized(text)
  const limit = Math.min(8, Math.floor(needle.length / 8))
  const candidateStarts = new Set<number>()
  // At least one of k+1 disjoint pieces is intact after k edits. Only run
  // edit distance near those occurrences, even on long or text-heavy pages.
  for (let part = 0; part <= limit; part++) {
    const offset = Math.floor((part * needle.length) / (limit + 1))
    const piece = needle.slice(offset, Math.floor(((part + 1) * needle.length) / (limit + 1)))
    for (let index = value.indexOf(piece); index !== -1; index = value.indexOf(piece, index + 1)) {
      for (let shift = -limit; shift <= limit; shift++) {
        const start = index - offset + shift
        if (start >= 0 && start + needle.length - limit <= value.length) candidateStarts.add(start)
      }
    }
  }
  const matches: TextMatch[] = []
  for (const start of candidateStarts) {
    const match = matchAt(value, needle, start, limit)
    if (match) matches.push(match)
  }
  // Nearby starts and ends describe the same occurrence. Prefer the closest
  // spelling, and keep distinct occurrences for ambiguity checks.
  matches.sort(
    (a, b) =>
      a.edits - b.edits ||
      Math.abs(a.end - a.start - needle.length) - Math.abs(b.end - b.start - needle.length),
  )
  const selected: TextMatch[] = []
  for (const match of matches) {
    if (
      selected.some(
        (other) =>
          Math.abs(match.start - other.start) <= limit * 2 && Math.abs(match.end - other.end) <= limit * 2,
      )
    )
      continue
    selected.push(match)
  }
  for (const { start, end, edits } of selected.sort((a, b) => a.start - b.start)) {
    const last = offsets[end - 1]
    yield { start: offsets[start], end: last + (text.codePointAt(last)! > 0xffff ? 2 : 1), edits }
  }
}

function matchAt(text: string, needle: string, start: number, limit: number): TextMatch | undefined {
  const width = Math.min(needle.length + limit, text.length - start)
  const outside = limit + 1
  let previous = new Uint16Array(width + 1)
  let current = new Uint16Array(width + 1)
  previous.fill(outside)
  for (let column = 0; column <= limit; column++) previous[column] = column
  for (let row = 1; row <= needle.length; row++) {
    const lo = Math.max(1, row - limit)
    const hi = Math.min(width, row + limit)
    current[lo - 1] = lo === 1 ? row : outside
    if (hi < width) current[hi + 1] = outside
    let best = current[lo - 1]
    for (let column = lo; column <= hi; column++) {
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + Number(needle[row - 1] !== text[start + column - 1]),
      )
      best = Math.min(best, current[column])
    }
    if (best > limit) return undefined
    const swap = previous
    previous = current
    current = swap
  }
  let edits = outside
  let length = needle.length
  for (let column = needle.length - limit; column <= width; column++) {
    if (
      previous[column] < edits ||
      (previous[column] === edits && Math.abs(column - needle.length) < Math.abs(length - needle.length))
    ) {
      edits = previous[column]
      length = column
    }
  }
  return edits <= limit ? { start, end: start + length, edits } : undefined
}
