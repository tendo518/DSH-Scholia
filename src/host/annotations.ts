import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DocumentError } from '../lib/errors.js'
import type { Annotation, PageSize, ReviewAnchor } from '../shared/document.js'
import { isInteger, isRecord, type Body } from './context.js'

interface Store {
  version: 1
  snapshots?: Record<string, string>
  sent?: ReviewAnchor[]
  file: string
  annotations: Annotation[]
}
interface AnnotationResult {
  file: string
  annotations: Annotation[]
  snapshots?: Record<string, string>
  created?: Annotation[]
  deletedIds?: string[]
}
const pending = new Map<string, Promise<AnnotationResult>>()

export function createAnnotationStore(directory: string) {
  function storePath(absolute: string) {
    const key = createHash('sha1').update(absolute).digest('hex').slice(0, 16)
    return join(directory, `${key}.json`)
  }

  async function readStore(absolute: string): Promise<Store> {
    try {
      const parsed = JSON.parse(await readFile(storePath(absolute), 'utf8'))
      if (
        parsed?.version === 1 &&
        Array.isArray(parsed.annotations) &&
        parsed.annotations.every(
          (entry: unknown) =>
            isRecord(entry) &&
            typeof entry.id === 'string' &&
            typeof entry.comment === 'string' &&
            isInteger(entry.page) &&
            entry.page > 0 &&
            ['x', 'y', 'w', 'h'].every((field) => Number.isFinite(entry[field])),
        )
      ) {
        return {
          version: 1,
          file: absolute,
          annotations: parsed.annotations,
          snapshots: parsed.snapshots,
          sent: Array.isArray(parsed.sent) ? parsed.sent : undefined,
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { version: 1, file: absolute, annotations: [] }
      if (!(error instanceof SyntaxError)) throw error
    }
    throw new DocumentError(
      'typst/annotation-store-invalid',
      `Could not read the annotation data for ${absolute}.`,
    )
  }

  async function writeStore(absolute: string, store: Store) {
    await mkdir(directory, { recursive: true })
    const target = storePath(absolute)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
      await rename(temporary, target)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async function applyAction(absolute: string, body: Body): Promise<AnnotationResult> {
    const action = typeof body.action === 'string' ? body.action : 'list'
    const store = await readStore(absolute)

    if (action === 'list') {
      // Older builds could paint two marks the same colour; repair on read so a
      // page that already looked wrong becomes readable without being rebuilt.
      if (dedupeColors(store)) await writeStore(absolute, store)
      return { file: absolute, annotations: store.annotations }
    }
    if (action === 'snapshots') {
      const ids = new Set(Array.isArray(body.ids) ? body.ids : [])
      const snapshots: Record<string, string> = {}
      for (const mark of store.annotations)
        if (ids.has(mark.id) && mark.snapshotKey && store.snapshots?.[mark.snapshotKey])
          snapshots[mark.snapshotKey] = store.snapshots[mark.snapshotKey]
      return { file: absolute, annotations: [], snapshots }
    }
    if (action === 'add') {
      const pageCount = isInteger(body.pageCount) ? body.pageCount : undefined
      const created = []
      const taken = new Set(store.annotations.map((entry) => entry.color).filter(isInteger))
      for (const input of Array.isArray(body.annotations) ? body.annotations : [body]) {
        const annotation = normalizeAnnotation(input, pageCount, taken)
        if (isRecord(input) && typeof input.snapshot === 'string') {
          if (
            input.snapshot.length > 3_500_000 ||
            !input.snapshot.startsWith('/9j/') ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(input.snapshot)
          )
            throw new DocumentError('typst/bad-image', 'Invalid annotation snapshot.')
          const key = createHash('sha256')
            .update(String(input.revision ?? ''))
            .update('\0')
            .update(input.snapshot)
            .digest('hex')
          ;(store.snapshots ??= {})[key] = input.snapshot
          annotation.snapshotKey = key
        }
        taken.add(annotation.color)
        store.annotations.push(annotation)
        created.push(annotation)
      }
      await writeStore(absolute, store)
      return { file: absolute, created, annotations: store.annotations }
    }
    if (action === 'update') {
      const target = store.annotations.find((entry) => entry.id === body.id)
      if (target === undefined)
        throw new DocumentError('typst/annotation-not-found', `No annotation ${body.id}.`)
      const patch = isRecord(body.patch) ? body.patch : {}
      if (typeof patch?.comment === 'string' && patch.comment.trim().length > 0) {
        target.comment = patch.comment.trim().slice(0, 2000)
      }
      if (patch?.status === 'open' || patch?.status === 'resolved') target.status = patch.status

      target.updatedAt = new Date().toISOString()
      await writeStore(absolute, store)
      return { file: absolute, annotations: store.annotations }
    }
    if (action === 'delete' || action === 'archive') {
      const ids = new Set(Array.isArray(body.ids) ? body.ids : [body.id])
      const removed = store.annotations.filter((entry) => ids.has(entry.id))
      const deletedIds = removed.map((entry) => entry.id)
      if (deletedIds.length > 0) {
        store.annotations = store.annotations.filter((entry) => !ids.has(entry.id))
        if (action === 'archive') {
          const archived = removed.map(({ id, page, quote, revision, rects, selectionRect, x, y, w, h }) => ({
            id,
            page,
            quote,
            revision,
            rects,
            selectionRect,
            x,
            y,
            w,
            h,
          }))
          store.sent = [...(store.sent ?? []), ...archived].slice(-500)
        }
        const used = new Set(store.annotations.map((entry) => entry.snapshotKey))
        for (const key of Object.keys(store.snapshots ?? {})) if (!used.has(key)) delete store.snapshots![key]
        await writeStore(absolute, store)
      }
      return { file: absolute, annotations: store.annotations, deletedIds }
    }
    throw new DocumentError('typst/bad-action', `Unknown annotation action "${action}".`)
  }

  // A list may repair old colours, so it participates in the same file queue.
  function dispatch(absolute: string, body: Body) {
    const key = storePath(absolute)
    const previous = pending.get(key)
    const next = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => applyAction(absolute, body))
    pending.set(key, next)
    return next.finally(() => {
      if (pending.get(key) === next) pending.delete(key)
    })
  }
  return Object.assign(dispatch, {
    async lookup(absolute: string, id: string) {
      const store = await readStore(absolute)
      return (
        store.annotations.find((entry) => entry.id === id) ?? store.sent?.find((entry) => entry.id === id)
      )
    },
  })
}

/**
 * Normalize one submitted annotation.
 * @param input - the Client's payload.
 * @param pageCount - compiled page count, when known.
 * @returns a stored annotation.
 */
function normalizeAnnotation(value: unknown, pageCount: number | undefined, taken: Set<number>): Annotation {
  const input = isRecord(value) ? value : {}
  const clamp = (value: unknown, low: number, high: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback
  const page = isInteger(input?.page) && input.page >= 1 ? input.page : 1
  if (pageCount !== undefined && pageCount > 0 && page > pageCount) {
    throw new DocumentError(
      'typst/page-not-found',
      `Annotation page ${page} is outside this document (${pageCount}).`,
    )
  }
  const comment = typeof input?.comment === 'string' ? input.comment.trim().slice(0, 2000) : ''
  if (comment.length === 0) throw new DocumentError('typst/empty-comment', 'An annotation needs a comment.')
  // The Client turns this index into a colour, so a mark and its list row match.
  // The index is picked against the marks already on this file: a process-wide
  // counter restarts at zero, which paints the first mark of every session the
  // same colour as one already on the page.
  const colour = isInteger(input?.color) ? Math.max(0, Math.min(7, input.color)) : nextColor(taken)
  const rectOf = (rect: Record<string, unknown> | null) => ({
    x: clamp(rect?.x, 0, 1, 0),
    y: clamp(rect?.y, 0, 1, 0),
    w: clamp(rect?.w, 0.002, 1, 0.2),
    h: clamp(rect?.h, 0.002, 1, 0.02),
  })
  const rects = (Array.isArray(input?.rects) ? input.rects : [input]).slice(0, 40).map(rectOf)
  const first = rects[0] ?? { x: 0, y: 0, w: 0.2, h: 0.02 }
  let originalSize: PageSize | undefined
  const size = input.originalSize
  if (
    isRecord(size) &&
    typeof size.width === 'number' &&
    Number.isFinite(size.width) &&
    size.width > 0 &&
    typeof size.height === 'number' &&
    Number.isFinite(size.height) &&
    size.height > 0
  ) {
    originalSize = { width: size.width, height: size.height }
    if (
      Array.isArray(size.transform) &&
      size.transform.length === 6 &&
      size.transform.every((n) => typeof n === 'number' && Number.isFinite(n))
    )
      originalSize.transform = size.transform
  }
  return {
    id: `ann_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
    page,
    x: first.x,
    y: first.y,
    w: first.w,
    h: first.h,
    rects,
    quote: typeof input?.quote === 'string' ? input.quote.trim().slice(0, 1000) : '',
    comment,
    color: colour,
    ...(originalSize ? { originalSize } : {}),
    ...(isRecord(input.selectionRect) ? { selectionRect: rectOf(input.selectionRect) } : {}),
    ...(typeof input.revision === 'string' ? { revision: input.revision } : {}),
    ...(input.kind === 'text' || input.kind === 'point' || input.kind === 'area' ? { kind: input.kind } : {}),
    status: 'open',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}
/**
 * Give every annotation on a file a distinct colour.
 * @param store - the loaded store, mutated in place.
 * @returns whether anything changed.
 */
function dedupeColors(store: Store) {
  const seen = new Set<number>()
  let changed = false
  for (const entry of store.annotations) {
    if (!isInteger(entry.color) || seen.has(entry.color)) {
      const color = nextColor(seen)
      if (entry.color !== color) changed = true
      entry.color = color
    }
    seen.add(entry.color)
  }
  return changed
}

/** Palette size, mirrored by the Client's MARK_PALETTE. */
const PALETTE_SIZE = 8

/**
 * Pick the next unused palette index.
 * @param taken - indexes already used on this file.
 * @returns a free index, or the least-used one once the palette is full.
 */
function nextColor(taken: Set<number>) {
  for (let index = 0; index < PALETTE_SIZE; index += 1) {
    if (!taken.has(index)) return index
  }
  return taken.size % PALETTE_SIZE
}
