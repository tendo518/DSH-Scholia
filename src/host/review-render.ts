import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PDFPageProxy } from 'pdfjs-dist'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { findQuoteMatches } from '../client/text-geometry.js'
import { DocumentError } from '../lib/errors.js'
import { renderPages, selectPages } from '../lib/pages.js'
import { createRenderDirectory } from '../lib/paths.js'
import type { Diagnostic, ReviewAnchor, Rect } from '../shared/document.js'
import type { Target } from '../providers/types.js'
import type { Documents } from './documents.js'

export type ReviewMode = 'precise' | 'full_page'
type ReviewRequest = Target & {
  mode: ReviewMode
  pages?: string
  ppi: number
  quote?: string
  annotation?: ReviewAnchor
  signal?: AbortSignal
}

const MAX_SIDE = 4096
const MAX_PIXELS = 8_000_000

function union(rects: Rect[]): Rect | undefined {
  if (!rects.length) return undefined
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  }
}

/** Match in unrotated PDF coordinates, then project the result to the displayed page. */
async function quoteRect(page: PDFPageProxy, quote: string, number: number) {
  const [left, bottom, right, top] = page.view
  const width = right - left
  const height = top - bottom
  const items = (await page.getTextContent()).items.flatMap((item) => {
    if (!('str' in item)) return []
    const transform = [...item.transform]
    transform[4] -= left
    transform[5] -= bottom
    return [{ ...item, transform }]
  })
  const matches = findQuoteMatches(items, quote, width, height)
  const rect = union(matches.next().value ?? [])
  if (matches.next().value) {
    throw new DocumentError(
      'doc_render/ambiguous-anchor',
      `The quote occurs more than once on page ${number}. Use a longer quote or mode full_page for page ${number}.`,
    )
  }
  if (!rect) {
    throw new DocumentError(
      'doc_render/anchor-not-found',
      `Could not locate the quote on page ${number}. Confirm the page or use mode full_page.`,
    )
  }
  const viewport = page.getViewport({ scale: 1 })
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
    left + rect.x * width,
    top - (rect.y + rect.h) * height,
    left + (rect.x + rect.w) * width,
    top - rect.y * height,
  ])
  return {
    x: Math.min(x1, x2) / viewport.width,
    y: Math.min(y1, y2) / viewport.height,
    w: Math.abs(x1 - x2) / viewport.width,
    h: Math.abs(y1 - y2) / viewport.height,
  }
}

interface CanvasFactory {
  create(
    width: number,
    height: number,
  ): {
    canvas: HTMLCanvasElement & { toBuffer(type: 'image/png'): Buffer }
  }
}

async function renderPage(
  page: PDFPageProxy,
  canvasFactory: CanvasFactory,
  path: string,
  ppi: number,
  rect?: Rect,
  signal?: AbortSignal,
) {
  const viewport = page.getViewport({ scale: 1 })
  const margin = 12
  const left = rect ? Math.max(0, rect.x * viewport.width - margin) : 0
  const top = rect ? Math.max(0, rect.y * viewport.height - margin) : 0
  const right = rect ? Math.min(viewport.width, (rect.x + rect.w) * viewport.width + margin) : viewport.width
  const bottom = rect
    ? Math.min(viewport.height, (rect.y + rect.h) * viewport.height + margin)
    : viewport.height
  const width = right - left
  const height = bottom - top
  if (!(width > 0 && height > 0))
    throw new DocumentError('doc_render/empty-region', 'The selection has no visible area on this PDF page.')
  const scale = Math.min(
    ppi / 72,
    MAX_SIDE / Math.max(width, height),
    Math.sqrt(MAX_PIXELS / (width * height)),
  )
  const { canvas } = canvasFactory.create(
    Math.max(1, Math.floor(width * scale)),
    Math.max(1, Math.floor(height * scale)),
  )
  signal?.throwIfAborted()
  const render = page.render({
    canvas,
    viewport: page.getViewport({ scale }),
    transform: [1, 0, 0, 1, -left * scale, -top * scale],
  })
  const cancel = () => render.cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    await render.promise
    signal?.throwIfAborted()
    await writeFile(path, canvas.toBuffer('image/png'))
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

export async function renderReview({ providerFor, reviewPdfPath }: Documents, request: ReviewRequest) {
  const { absolute, workspace, mode, annotation, pages, ppi, signal } = request
  const revision: 'original' | 'current' = annotation ? 'original' : 'current'
  let diagnostics: Diagnostic[] = []
  let compiler = 'none'
  let pdfPath: string
  if (annotation) {
    if (!annotation.revision)
      throw new DocumentError(
        'doc_render/version-unavailable',
        'This annotation has no recorded PDF version. To inspect the current PDF, omit annotationId and specify a page.',
      )
    pdfPath = reviewPdfPath(request, annotation.revision)
  } else {
    const provider = providerFor(absolute)
    if (!provider) throw new DocumentError('doc_render/unsupported-file', 'This file has no PDF renderer.')
    const pdf = await provider.render({ absolute, workspace, format: 'pdf', ppi })
    pdfPath = pdf.outputs[0].path
    diagnostics = pdf.diagnostics
    compiler = pdf.compiler
  }
  signal?.throwIfAborted()
  const bytes = await readFile(pdfPath).catch(() => undefined)
  if (!bytes?.length) {
    throw new DocumentError(
      'doc_render/version-unavailable',
      revision === 'original'
        ? 'The PDF from annotation time is unavailable. To inspect the current PDF, omit annotationId and specify a page.'
        : 'The rendered PDF is unavailable.',
    )
  }
  const version =
    revision === 'original'
      ? annotation!.revision!
      : createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const packageUrl = import.meta.resolve('pdfjs-dist/package.json')
  const assets = (name: string) => fileURLToPath(new URL(`${name}/`, packageUrl))
  const task = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: assets('cmaps'),
    standardFontDataUrl: assets('standard_fonts'),
    wasmUrl: assets('wasm'),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  })
  try {
    const pdf = await task.promise
    const selector = annotation ? String(annotation.page) : pages
    const selected = renderPages(selector, pdf.numPages)
    if (mode === 'precise' && selected.length !== 1) {
      throw new DocumentError(
        'doc_render/one-page-required',
        'Precise mode needs one page. Give one page or an annotation ID.',
      )
    }
    const filename = basename(absolute, extname(absolute))
    const directory = await createRenderDirectory(workspace, 'review', filename)
    const outputs = []
    for (const number of selected) {
      signal?.throwIfAborted()
      const page = await pdf.getPage(number)
      let region: Rect | undefined
      if (mode === 'precise') {
        if (annotation) {
          region = annotation.selectionRect ?? union(annotation.rects ?? []) ?? annotation
        } else {
          const quote = request.quote
          if (!quote) {
            throw new DocumentError(
              'doc_render/anchor-not-found',
              `No text anchor is available for the current PDF. Use mode full_page for page ${number}.`,
            )
          }
          region = await quoteRect(page, quote, number)
        }
      }
      const path = join(directory, `page-${number}${region ? '-region' : ''}.png`)
      await renderPage(page, pdf.canvasFactory as CanvasFactory, path, ppi, region, signal)
      outputs.push({ page: number, path })
    }
    return {
      outputs,
      pageCount: pdf.numPages,
      diagnostics,
      compiler,
      mode,
      revision,
      version,
      omittedPages: selectPages(selector, pdf.numPages).length - outputs.length,
    }
  } finally {
    await task.destroy()
  }
}
