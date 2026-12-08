import { readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PDFPageProxy } from 'pdfjs-dist'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { DocumentError } from '../lib/errors.js'
import { createRenderDirectory } from '../lib/paths.js'
import type { ReviewAnchor, Rect } from '../shared/document.js'
import type { Target } from '../providers/types.js'
import type { Documents } from './documents.js'

export interface AnnotationImage {
  path: string
  page: number
}

type ImageRequest = Target & {
  annotation: ReviewAnchor
  view: 'region' | 'page'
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
    throw new DocumentError(
      'doc_annotation_image/empty-region',
      'The selection has no visible area on this PDF page.',
    )
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)))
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

export async function renderAnnotationImage(
  { reviewPdfPath }: Documents,
  request: ImageRequest,
): Promise<AnnotationImage> {
  const { absolute, workspace, annotation, view, signal } = request
  const bytes = annotation.revision
    ? await readFile(reviewPdfPath(request, annotation.revision), { signal }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return undefined
          throw error
        },
      )
    : undefined
  signal?.throwIfAborted()
  if (!bytes?.length) {
    throw new DocumentError(
      'doc_annotation_image/version-unavailable',
      'The PDF from annotation time is unavailable in this workspace.',
    )
  }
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
    if (annotation.page > pdf.numPages) {
      throw new DocumentError(
        'doc_annotation_image/page-not-found',
        'The recorded page is outside the saved PDF.',
      )
    }
    const page = await pdf.getPage(annotation.page)
    const region =
      view === 'region'
        ? (annotation.selectionRect ?? union(annotation.rects ?? []) ?? annotation)
        : undefined
    const directory = await createRenderDirectory(workspace, 'review', basename(absolute, extname(absolute)))
    const path = join(directory, `page-${annotation.page}${region ? '-region' : ''}.png`)
    await renderPage(page, pdf.canvasFactory as CanvasFactory, path, region, signal)
    return { path, page: annotation.page }
  } finally {
    await task.destroy()
  }
}
