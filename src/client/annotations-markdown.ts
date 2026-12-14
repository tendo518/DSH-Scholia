import type { Annotation, PageSize, Placement, Rect, SelectionKind, SourceMatch } from '../shared/document.js'

/** Where a mark sits on the PDF that is open now. */
export type AnnotationLocation = 'current' | 'relocated' | 'lost' | 'pending'

/** A source position, or the knowledge that the position has none. */
export type SourceLocation =
  | { file: string; line: number; column: number | null; quality: 'mapped' | 'nearby' }
  | { quality: 'miss' }

/** One annotation as an export describes it. */
export interface AnnotationRecord {
  id: string
  /** The page on the open PDF. */
  page: number
  /** The page recorded when the annotation was made. */
  originalPage: number
  location: AnnotationLocation
  kind?: SelectionKind
  /** Fractions of the page, top-left origin. */
  rects: Rect[]
  pageSize?: PageSize
  selectionRect?: Rect
  quote: string
  comment: string
  source: SourceLocation | null
  status: Annotation['status']
  createdAt: string
  updatedAt: string
}

export interface AnnotationExport {
  document: string
  pageCount: number
  /** Present for a standalone PDF; a match lets an import trust the recorded positions. */
  pdfDigest?: string
  sourceMap?: string
  /** Test seam; defaults to now. */
  exportedAt?: string
}

const FENCE = '````'
const round = (value: number) => Math.round(value * 10000) / 10000
const KIND: Record<SelectionKind, string> = { text: 'Text', area: 'Area', point: 'Point' }

export function rectOf(rect: Rect): Rect {
  return { x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h) }
}

/** Reduce a resolve result to what an export keeps. */
export function sourceOf(match: SourceMatch | undefined): SourceLocation | null {
  if (!match?.line) return match?.quality === 'miss' ? { quality: 'miss' } : null
  return {
    file: match.file ?? '',
    line: match.line,
    column: match.column,
    quality: match.quality === 'nearby' ? 'nearby' : 'mapped',
  }
}

/**
 * Write annotations as Markdown for people, each with a JSON block for programs.
 *
 * Structural labels stay English so a reader can rely on them; comments and
 * quotes are the reader's own text.
 */
export function formatAnnotationsMarkdown(exported: AnnotationExport, records: AnnotationRecord[]) {
  const count = (status: Annotation['status']) => records.filter((r) => r.status === status).length
  const at = (location: AnnotationLocation) => records.filter((r) => r.location === location).length
  const lines = [
    `# Annotations for \`${exported.document}\``,
    '',
    `- Document: \`${exported.document}\``,
    `- Pages: ${exported.pageCount}`,
    ...(exported.pdfDigest ? [`- PDF digest: \`${exported.pdfDigest}\``] : []),
    `- Exported: ${exported.exportedAt ?? new Date().toISOString()}`,
    `- Annotations: ${records.length} (${count('open')} open, ${count('resolved')} resolved)`,
    `- Locations: ${at('current')} current, ${at('relocated')} relocated, ${at('lost')} lost, ${at('pending')} unresolved (against the open PDF)`,
    `- Source locations: ${exported.sourceMap ?? 'unavailable'}`,
  ]
  for (const [index, record] of records.entries()) {
    const place =
      record.location === 'current'
        ? ''
        : record.location === 'relocated'
          ? `Location: relocated from page ${record.originalPage}`
          : record.location === 'lost'
            ? `Location: lost; recorded on page ${record.originalPage}`
            : `Location: not resolved yet; recorded on page ${record.originalPage}`
    const source =
      record.source && 'file' in record.source
        ? `Source: \`${record.source.file}:${record.source.line}${
            record.source.column === null ? '' : `:${record.source.column}`
          }\`${record.source.quality === 'nearby' ? ' (nearby line)' : ''}`
        : record.source
          ? 'Source: no source location at this position'
          : ''
    lines.push(
      '',
      `## ${index + 1}. Page ${record.page} · ${KIND[record.kind ?? 'text']} · ${
        record.status === 'resolved' ? 'Resolved' : 'Open'
      }`,
    )
    if (place || source) lines.push('', [place, source].filter(Boolean).join(' · '))
    if (record.quote) lines.push('', ...record.quote.split(/\r?\n/).map((line) => `> ${line}`))
    lines.push(
      '',
      record.comment.replace(/^`{4,}/gm, (ticks) => `\\${ticks}`),
      '',
      '<details><summary>Annotation JSON</summary>',
      '',
      `${FENCE}json`,
      JSON.stringify(record, null, 2),
      FENCE,
      '',
      '</details>',
    )
  }
  return `${lines.join('\n')}\n`
}

const BLOCK = /^````json[ \t]*\r?\n([\s\S]*?)\r?\n````[ \t]*$/gm
const DIGEST = /^- PDF digest: `([a-f0-9]{64})`$/m
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
const isRect = (r: unknown): r is Rect =>
  object(r) &&
  [r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)

function record(entry: unknown) {
  if (!object(entry) || typeof entry.comment !== 'string' || !entry.comment.trim()) return
  if (typeof entry.page !== 'number' || !Number.isInteger(entry.page) || entry.page < 1) return
  if (!Array.isArray(entry.rects) || !entry.rects.length || !entry.rects.every(isRect)) return
  // Import only annotation fields. The Host validates sizes and assigns a new ID.
  return {
    id: typeof entry.id === 'string' ? entry.id : '',
    page: entry.page,
    location: entry.location,
    kind: entry.kind,
    rects: entry.rects,
    originalSize: entry.pageSize,
    selectionRect: isRect(entry.selectionRect) ? entry.selectionRect : undefined,
    quote: typeof entry.quote === 'string' ? entry.quote : '',
    comment: entry.comment,
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
}

/**
 * Read the annotations an export wrote. The Host checks each one again before
 * saving, so this only separates annotation blocks from other content.
 */
export function parseAnnotationsMarkdown(text: string) {
  const records = []
  for (const [, body] of text.matchAll(BLOCK)) {
    let value: unknown
    try {
      value = JSON.parse(body)
    } catch {
      continue
    }
    const parsed = record(value)
    if (parsed) records.push(parsed)
  }
  return { pdfDigest: DIGEST.exec(text.split(/^## /m, 1)[0])?.[1], records }
}

/**
 * Place each annotation on the open PDF.
 *
 * A mark made on another revision follows its quote; `anchors` holds those
 * results and is still filling in while the reader works.
 */
export function locateAnnotations(
  annotations: Annotation[],
  version: string | undefined,
  anchors: ReadonlyMap<string, Placement | null>,
) {
  const located = annotations.map((entry) => {
    if (entry.revision === version) return { entry, location: 'current' as const, place: undefined }
    const place = anchors.get(entry.id)
    return {
      entry,
      location: (place ? 'relocated' : place === null ? 'lost' : 'pending') as AnnotationLocation,
      place,
    }
  })
  const queries = located.map(({ entry, location, place }) =>
    // A lost mark has no position to map; the Host answers "unavailable".
    location === 'lost' || location === 'pending'
      ? { page: 0, rects: [] }
      : { page: place?.page ?? entry.page, rects: place?.rects ?? entry.rects },
  )
  return { located, queries }
}

/** Turn one located annotation and its source match into an export record. */
export function annotationRecord(
  located: ReturnType<typeof locateAnnotations>['located'][number],
  match: SourceMatch | undefined,
  pageSizes: PageSize[],
): AnnotationRecord {
  const { entry, location, place } = located
  const page = place?.page ?? entry.page
  return {
    id: entry.id,
    page,
    originalPage: entry.page,
    location,
    ...(entry.kind ? { kind: entry.kind } : {}),
    rects: (place?.rects ?? entry.rects).map(rectOf),
    pageSize: location === 'lost' || location === 'pending' ? entry.originalSize : pageSizes[page - 1],
    ...(location === 'current' && entry.selectionRect ? { selectionRect: rectOf(entry.selectionRect) } : {}),
    quote: entry.quote ?? '',
    comment: entry.comment,
    source: location === 'lost' || location === 'pending' ? null : sourceOf(match),
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
}
