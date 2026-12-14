import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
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
  /** Marks an import left out because this file already holds them. */
  skipped?: number
}
const pending = new Map<string, Promise<AnnotationResult>>()

export function createAnnotationStore(directory: string) {
  const documentKey = (absolute: string) => createHash('sha1').update(absolute).digest('hex').slice(0, 16)
  const storePath = (key: string) => join(directory, `${key}.json`)

  async function readStore(key: string): Promise<Store | undefined> {
    try {
      const parsed = JSON.parse(await readFile(storePath(key), 'utf8'))
      if (
        parsed?.version === 1 &&
        typeof parsed.file === 'string' &&
        isAbsolute(parsed.file) &&
        documentKey(parsed.file) === key &&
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
          file: parsed.file,
          annotations: parsed.annotations,
          snapshots: parsed.snapshots,
          sent: Array.isArray(parsed.sent) ? parsed.sent : undefined,
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      if (!(error instanceof SyntaxError)) throw error
    }
    throw new DocumentError(
      'typst/annotation-store-invalid',
      `Could not read annotation data in ${key}.json.`,
    )
  }

  async function writeStore(key: string, store: Store) {
    await mkdir(directory, { recursive: true })
    const target = storePath(key)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
      await rename(temporary, target)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  async function applyAction(absolute: string, key: string, body: Body): Promise<AnnotationResult> {
    const action = typeof body.action === 'string' ? body.action : 'list'
    const store: Store = (await readStore(key)) ?? { version: 1, file: absolute, annotations: [] }
    if (store.file !== absolute) {
      throw new DocumentError('typst/annotation-store-invalid', `Annotation data does not match ${absolute}.`)
    }

    if (action === 'list') {
      // Older builds could paint two marks the same colour; repair on read so a
      // page that already looked wrong becomes readable without being rebuilt.
      if (dedupeColors(store)) await writeStore(key, store)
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
        const id = `ann_${key}_${randomUUID().replaceAll('-', '')}`
        const annotation = normalizeAnnotation(id, input, pageCount, taken)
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
      await writeStore(key, store)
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
      await writeStore(key, store)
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
        await writeStore(key, store)
      }
      return { file: absolute, annotations: store.annotations, deletedIds }
    }
    if (action === 'import') {
      // Every record becomes a new mark on this file, except one it already
      // holds, so reading the same export twice changes nothing.
      const pageCount = isInteger(body.pageCount) ? body.pageCount : undefined
      const taken = new Set(store.annotations.map((entry) => entry.color).filter(isInteger))
      const present = new Set(store.annotations.map(fingerprint))
      const existing = new Map(store.annotations.map((entry) => [entry.id, entry]))
      const created: Annotation[] = []
      let skipped = 0
      for (const input of Array.isArray(body.annotations) ? body.annotations : []) {
        const record = isRecord(input) ? input : {}
        // A relocated export has new coordinates but still names the original mark.
        const prior = typeof record.id === 'string' ? existing.get(record.id) : undefined
        if (prior && prior.comment === record.comment && prior.quote === record.quote) {
          skipped += 1
          continue
        }
        const annotation = normalizeAnnotation(
          `ann_${key}_${randomUUID().replaceAll('-', '')}`,
          input,
          pageCount,
          taken,
        )
        const keyOfMark = fingerprint(annotation)
        if (present.has(keyOfMark)) {
          skipped += 1
          continue
        }
        present.add(keyOfMark)
        if (record.status === 'resolved') annotation.status = 'resolved'
        for (const field of ['createdAt', 'updatedAt'] as const) {
          const time = record[field]
          if (typeof time === 'string' && !Number.isNaN(Date.parse(time)))
            annotation[field] = new Date(time).toISOString()
        }
        taken.add(annotation.color)
        store.annotations.push(annotation)
        created.push(annotation)
      }
      if (created.length > 0) await writeStore(key, store)
      return { file: absolute, annotations: store.annotations, created, skipped }
    }
    throw new DocumentError('typst/bad-action', `Unknown annotation action "${action}".`)
  }

  // A list may repair old colours, so it participates in the same file queue.
  function dispatch(absolute: string, body: Body) {
    const key = documentKey(absolute)
    const path = storePath(key)
    const previous = pending.get(path)
    const next = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => applyAction(absolute, key, body))
    pending.set(path, next)
    return next.finally(() => {
      if (pending.get(path) === next) pending.delete(path)
    })
  }

  function findAnchor(store: Store | undefined, id: string) {
    if (!store) return undefined
    const annotation =
      store.annotations.find((entry) => entry.id === id) ?? store.sent?.find((entry) => entry?.id === id)
    return annotation && { absolute: store.file, annotation }
  }

  return Object.assign(dispatch, {
    async lookup(id: string, signal?: AbortSignal) {
      const key = /^ann_([a-f0-9]{16})_[a-f0-9]{32}$/.exec(id)?.[1]
      if (key) return findAnchor(await readStore(key), id)
      if (!/^ann_[a-f0-9]{16}$/.test(id)) return undefined

      // IDs issued by earlier versions lack a document key. Keep old review messages working.
      const files = await readdir(directory, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return []
          throw error
        },
      )
      for (const file of files) {
        signal?.throwIfAborted()
        if (!file.isFile() || !/^[a-f0-9]{16}\.json$/.test(file.name)) continue
        const store = await readStore(file.name.slice(0, 16)).catch((error: unknown) => {
          if (error instanceof DocumentError && error.code === 'typst/annotation-store-invalid')
            return undefined
          throw error
        })
        const match = findAnchor(store, id)
        if (match) return match
      }
    },
  })
}

export type AnnotationStore = ReturnType<typeof createAnnotationStore>

/** What makes an imported mark the same as one already stored: where, what and how it was marked. */
function fingerprint(entry: Annotation): string {
  return JSON.stringify([
    entry.page,
    entry.kind,
    entry.quote,
    entry.comment,
    entry.rects.map(({ x, y, w, h }) => [x, y, w, h].map((v) => Math.round(v * 10000))),
  ])
}

function normalizeAnnotation(
  id: string,
  value: unknown,
  pageCount: number | undefined,
  taken: Set<number>,
): Annotation {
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
    id,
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
