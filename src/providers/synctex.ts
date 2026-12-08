import { gunzipSync } from 'node:zlib'
import type { QueryPoint, SourceHit } from './types.js'

export interface SyncBox {
  tag: number
  line: number
  x: number
  y: number
  width: number
  height: number
  depth: number
  children: SyncBox[]
}
interface SyncPage {
  number: number
  root?: SyncBox
}

/** One box or leaf in a SyncTeX file. */
const SYNCTEX_OPEN = /^([[({])(\d+),(\d+):(-?\d+),(-?\d+):(\d+),(\d+),(\d+)$/
const SYNCTEX_LEAF = /^([hvkxg$])(\d+),(\d+):(-?\d+),(-?\d+)(?::(\d+)(?:,(\d+),(\d+))?)?$/
/** TeX scaled points per big point. */
const SCALED_POINTS = 65536

/**
 * Parse a SyncTeX index into page box trees.
 *
 * The command-line tool answers "nearest node", which lands on the enclosing body
 * box for anything between lines; the file itself holds the real box geometry, so
 * containment can be answered exactly.
 * @param raw - the `.synctex` or `.synctex.gz` bytes.
 * @returns input file paths and, per page, the root box.
 */
export function parseSynctex(raw: Buffer, maxOutputLength?: number) {
  const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength }) : raw).toString(
    'utf8',
  )
  const inputs = new Map<number, string>()
  const pages = new Map<number, SyncPage>()
  let format: string | undefined
  let version: string | undefined
  let complete = false
  let magnify = 1000
  let inContent = false
  let page: SyncPage | undefined
  const stack: SyncBox[] = []
  // Scaled points → big points, undoing the file's magnification.
  const scale = (value: number) => (value * 1000) / magnify / SCALED_POINTS

  for (const raw_line of text.split('\n')) {
    const line = raw_line.trim()
    if (line.startsWith('Input:')) {
      const rest = line.slice(6)
      const cut = rest.indexOf(':')
      inputs.set(Number(rest.slice(0, cut)), rest.slice(cut + 1))
      continue
    }
    if (line.startsWith('SyncTeX Version:')) {
      version = line.slice('SyncTeX Version:'.length).trim()
      continue
    }
    if (line.startsWith('Output:')) {
      format = line.slice('Output:'.length).trim()
      continue
    }
    if (inContent && line === 'Postamble:') {
      complete = true
      continue
    }
    if (line.startsWith('Magnification:')) {
      magnify = Number(line.slice(14).trim()) || 1000
      continue
    }
    if (line === 'Content:') {
      inContent = true
      continue
    }
    if (!inContent) continue
    // After `Content:` a `!` line is the number of records that follow, not a
    // magnification: reading it as one scaled every coordinate by ~2.4 and made
    // every lookup miss, which is why marks fell back to page fractions.
    if (line.startsWith('!')) continue
    if (line.startsWith('{')) {
      page = { number: Number(line.slice(1)) || pages.size + 1, root: undefined }
      pages.set(page.number, page)
      stack.length = 0
      continue
    }
    if (line.startsWith('}')) {
      page = undefined
      continue
    }
    if (page === undefined) continue

    const open = SYNCTEX_OPEN.exec(line)
    if (open !== null) {
      const [, bracket, tag, source, h, v, w, height, depth] = open
      const box: SyncBox = {
        tag: Number(tag),
        line: Number(source),
        x: scale(Number(h)),
        y: scale(Number(v)),
        width: scale(Number(w)),
        height: scale(Number(height)),
        depth: scale(Number(depth)),
        children: [],
      }
      const parent = stack[stack.length - 1]
      if (parent === undefined) page.root = box
      else parent.children.push(box)
      if (bracket === '[' || bracket === '(') stack.push(box)
      continue
    }
    if (line === ')' || line === ']') {
      stack.pop()
      continue
    }
    const leaf = SYNCTEX_LEAF.exec(line)
    if (leaf !== null) {
      const [, , tag, source, h, v, w, height, depth] = leaf
      const parent = stack[stack.length - 1]
      if (parent !== undefined) {
        parent.children.push({
          tag: Number(tag),
          line: Number(source),
          x: scale(Number(h)),
          y: scale(Number(v)),
          width: scale(Number(w ?? 0)),
          height: scale(Number(height ?? 0)),
          depth: scale(Number(depth ?? 0)),
          children: [],
        })
      }
    }
  }
  return { inputs, pages, format, version, complete }
}

/**
 * Find the source line behind a page point.
 *
 * Walks down to the deepest box that contains the point, then, because most clicks
 * land between text lines rather than inside one, snaps to the nearest line box
 * within a few points. The page's outer box carries the last line of the file and
 * never describes content, so it is ignored.
 * @param parsed - the result of {@link parseSynctex}.
 * @param pageNumber - 1-based page number.
 * @param x - page point from the left edge.
 * @param y - page point from the top edge.
 * @param snap - how far to look for a line box, in points.
 * @returns the line and file, or undefined.
 */
export function lookupSynctex(
  parsed: ReturnType<typeof parseSynctex>,
  pageNumber: number,
  x: number,
  y: number,
  snap = 12,
) {
  const page = parsed.pages.get(pageNumber)
  if (page === undefined || page.root === undefined) return undefined
  const sourceOf = (node: SyncBox, nearby = false) => ({
    line: node.line,
    file: parsed.inputs.get(node.tag) ?? '',
    ...(nearby ? { nearby } : {}),
  })

  // Descend to the innermost box that contains the point. Containers carry a source
  // line of their own (the page box carries whatever TeX last recorded), so only the
  // deepest box is evidence of what was printed there. Filtering boxes whose line
  // equals the page box's line — an earlier attempt — threw away real text lines
  // whenever the two happened to agree.
  let deep
  let node = page.root
  for (;;) {
    let next
    for (const child of node.children) {
      if (x < child.x || x > child.x + child.width) continue
      if (y < child.y - child.height || y > child.y + child.depth) continue
      next = child
      break
    }
    if (next === undefined) break
    node = next
    if (node.line >= 0) deep = node
  }
  if (deep !== undefined) return sourceOf(deep)

  // Nothing contains the point: it fell between lines, so take the nearest box whose
  // vertical distance is within `snap`.
  let best
  let bestDelta = snap
  const walk = (box: SyncBox) => {
    for (const child of box.children) {
      if (child.line >= 0 && child.width > 0) {
        const delta = Math.abs(child.y - y)
        if (delta <= bestDelta && x >= child.x && x <= child.x + child.width) {
          best = child
          bestDelta = delta
        }
      }
      walk(child)
    }
  }
  walk(page.root)
  return best === undefined ? undefined : sourceOf(best, true)
}

/** Resolve a mark from the source location with the most supporting samples. */
export function resolveSynctex(
  parsed: ReturnType<typeof parseSynctex>,
  queries: QueryPoint[][],
  sourcePath: (path: string) => string | undefined,
): (SourceHit | undefined)[] {
  return queries.map((points) => {
    const tally = new Map<string, { hit: SourceHit; count: number }>()
    for (const [page, [x, y]] of points) {
      const match = lookupSynctex(parsed, page, x, y)
      if (!match?.file || match.line < 1) continue
      const filepath = sourcePath(match.file)
      if (filepath === undefined) continue
      const key = `${match.file}:${match.line}`
      const hit = { line: match.line, column: null, filepath, nearby: match.nearby }
      const entry = tally.get(key)
      if (entry === undefined) tally.set(key, { hit, count: 1 })
      else {
        entry.count += 1
        if (!match.nearby) entry.hit = hit
      }
    }
    let best: { hit: SourceHit; count: number } | undefined
    for (const entry of tally.values()) {
      if (best === undefined || entry.count > best.count) best = entry
    }
    return best?.hit
  })
}
