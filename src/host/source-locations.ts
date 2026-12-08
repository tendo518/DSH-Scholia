import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { DocumentError } from '../lib/errors.js'
import { queryPoints } from '../lib/query-points.js'
import type { SourceLocator } from '../providers/source-locator.js'
import type { DocumentProvider, ResolveTarget, Target } from '../providers/types.js'
import type { Rect, SourceMatch } from '../shared/document.js'
import { isInteger, isRecord, type Body } from './context.js'
import { inspectPdfSourceLink } from './pdf-source-link.js'

function samples(annotation: unknown, pages: Body, linkedPdf: boolean) {
  if (!isRecord(annotation) || !isInteger(annotation.page) || annotation.page < 1) return []
  const size = pages[String(annotation.page)]
  if (!isRecord(size) || typeof size.width !== 'number' || typeof size.height !== 'number') return []
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0)
    return []
  // SyncTeX describes the untransformed page printed by TeX.
  if (linkedPdf) {
    if (!Array.isArray(size.transform)) return []
    const [a, b, c, d, e, f] = size.transform
    if (a !== 1 || b !== 0 || c !== 0 || d !== -1 || e !== 0 || f !== size.height) return []
  }
  if (!Array.isArray(annotation.rects)) return []
  const rects = annotation.rects.filter(
    (rect: unknown): rect is Rect =>
      isRecord(rect) &&
      [rect.x, rect.y, rect.w, rect.h].every((value) => typeof value === 'number' && Number.isFinite(value)),
  )
  return queryPoints({ page: annotation.page, rects }, { width: size.width, height: size.height })
}

function emptyMatch(quality: 'miss' | 'unavailable'): SourceMatch {
  return { quality, line: null, column: null, file: null, snippet: null }
}

export function createSourceLocations({
  resolveTarget,
  providerFor,
  pdfProvider,
  workspaceOf,
}: {
  resolveTarget: ResolveTarget
  providerFor(absolute: string): DocumentProvider | undefined
  pdfProvider: DocumentProvider
  workspaceOf(sessionId: unknown): string
}) {
  async function pdfSourceLink(target: Target, body: Body) {
    const { pdfDigest, version } = body
    if (typeof pdfDigest !== 'string' || !/^[a-f0-9]{64}$/.test(pdfDigest) || typeof version !== 'string') {
      throw new DocumentError('pdf/source-link-version', 'Open the PDF preview before linking its source.')
    }
    const pdf = await pdfProvider.probe(target)
    if (!pdf || pdf.version !== version) {
      throw new DocumentError(
        'pdf/source-link-stale',
        'The PDF changed. Refresh the preview and link its source again.',
      )
    }
    return inspectPdfSourceLink({ ...target, pdfDigest, pageCount: pdf.pageCount })
  }

  async function linkSource(body: Body) {
    const target = await resolveTarget(body.sessionId, body.file)
    if (providerFor(target.absolute) !== pdfProvider) {
      throw new DocumentError('pdf/source-link-file', 'Source linking is available for existing PDF files.')
    }
    const candidate = await pdfSourceLink(target, body)
    if (!(await candidate.isCurrent())) {
      throw new DocumentError(
        'pdf/source-link-stale',
        'The source files changed while linking. Try again after the build finishes.',
      )
    }
    return candidate.link
  }

  async function locatorFor(
    target: Target,
    body: Body,
    provider: DocumentProvider | undefined,
    linkedPdf: boolean,
  ): Promise<SourceLocator | undefined> {
    if (linkedPdf) {
      const candidate = await pdfSourceLink(target, body)
      if (candidate.link.id !== body.sourceLink) return undefined
      return {
        kind: candidate.link.kind,
        resolve: async (queries) => candidate.resolve(queries),
        isCurrent: candidate.isCurrent,
      }
    }
    if (!provider || typeof body.version !== 'string') return undefined
    const current = await provider.probe(target)
    if (!current?.locator || current.version !== body.version) return undefined
    const source = current.locator
    return {
      ...source,
      isCurrent: async () =>
        (await provider.probe(target))?.version === body.version && (await source.isCurrent?.()) !== false,
    }
  }

  async function resolveAction(body: Body) {
    const annotations: unknown[] = Array.isArray(body.annotations) ? body.annotations : []
    if (annotations.length === 0) return { matches: [] }
    const target = await resolveTarget(body.sessionId, body.file)
    const provider = providerFor(target.absolute)
    const linkedPdf = provider === pdfProvider && typeof body.sourceLink === 'string'
    const pages = isRecord(body.pageSizes) ? body.pageSizes : {}
    const queries = annotations.map((annotation) => samples(annotation, pages, linkedPdf))
    const unavailable = () => ({
      matches: queries.map(() => emptyMatch('unavailable')),
      ...(linkedPdf ? { sourceLinkUnavailable: true } : {}),
    })
    try {
      const locator = await locatorFor(target, body, provider, linkedPdf)
      if (!locator || (await locator.isCurrent?.()) === false) return unavailable()
      const hits = queries.some((points) => points.length > 0) ? await locator.resolve(queries) : []
      const workspace = await realpath(target.workspace).catch(() => target.workspace)
      const showAbsolute =
        body.absoluteSourcePaths === true || target.workspace !== workspaceOf(body.sessionId)
      const contents = new Map<string, string[]>()
      const matches: SourceMatch[] = []
      for (const [index, points] of queries.entries()) {
        const hit = hits[index]
        if (!hit) {
          matches.push(emptyMatch(points.length ? 'miss' : 'unavailable'))
          continue
        }
        const path = hit.filepath || target.absolute
        let lines = contents.get(path)
        if (!lines) {
          lines = (await readFile(path, 'utf8').catch(() => '')).split('\n')
          contents.set(path, lines)
        }
        const real = await realpath(path).catch(() => path)
        const local = relative(workspace, real)
        const from = Math.max(1, hit.line - 2)
        matches.push({
          quality: hit.nearby ? 'nearby' : 'mapped',
          line: hit.line,
          column: hit.column,
          file:
            showAbsolute || !local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)
              ? real
              : local,
          snippet: lines
            .slice(from - 1, hit.line + 2)
            .map((text, offset) => `${String(from + offset).padStart(4)} | ${text}`)
            .join('\n'),
        })
      }
      return (await locator.isCurrent?.()) === false ? unavailable() : { matches }
    } catch {
      return unavailable()
    }
  }
  return { linkSource, resolveAction }
}
