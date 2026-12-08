import type { PdfDocument, PdfModule, ViewerModule, FindHandlers } from './types.js'
declare global {
  var pdfjsLib: PdfModule | undefined
}

/** The vendored viewer layer, for search; the core is loaded first. */
const PDFJS_VIEWER_URL = '/dsh-scholia/vendor/pdf_viewer.mjs'
/** PDF.js build served by this plugin's Host half. */
const PDFJS_URL = '/dsh-scholia/vendor/pdf.min.mjs'
const PDFJS_WORKER_URL = '/dsh-scholia/vendor/pdf.worker.min.mjs'
/**
 * Wrap pdf.js's find controller.
 *
 * The controller is the viewer layer's own search: it fetches each page's text
 * itself, normalises it (ligatures, soft hyphens, accents), keeps the match
 * ranges per page, and walks them in reading order. All it asks for is an event
 * bus and something with `pagesCount` and `page`; the ranges it computes are
 * what this plugin paints, so the matching is not reimplemented here.
 * @param viewer - the vendored viewer layer.
 * @param pdfDoc - the opened document.
 * @param handlers - callbacks for match counts and page changes.
 * @returns the search handle.
 */
export function createFinder(viewer: ViewerModule, pdfDoc: PdfDocument, handlers: FindHandlers) {
  const eventBus = new viewer.EventBus()
  const linkService = {
    pagesCount: pdfDoc.numPages,
    _page: 1,
    get page() {
      return this._page
    },
    set page(value) {
      this._page = value
      handlers.onPage?.(value)
    },
  }
  const controller = new viewer.PDFFindController({ linkService, eventBus })
  controller.setDocument(pdfDoc)
  eventBus.on('updatefindcontrolstate', (payload) =>
    handlers.onState?.(payload.state ?? null, payload.matchesCount),
  )
  eventBus.on('updatefindmatchescount', (payload) => handlers.onState?.(null, payload.matchesCount))
  return {
    controller,
    /**
     * Ask for matches, or for the next one.
     * @param query - the text to find.
     * @param options - `again` for the next hit, `previous` for the one before.
     */
    search(query: string, options: { again?: boolean; previous?: boolean } = {}) {
      eventBus.dispatch('find', {
        source: null,
        type: options.again === true ? 'again' : '',
        query,
        phraseSearch: true,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: options.previous === true,
        matchDiacritics: true,
      })
    },
    /** Clear the matches and any pending search. */
    close() {
      eventBus.dispatch('findbarclose', { source: null })
    },
  }
}
/** Decode standard base64 into bytes.
 * @param {string} value - base64 text.
 * @returns the decoded bytes.
 */
export function decodeBase64(value: string) {
  const binary = globalThis.atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** The PDF.js module, loaded once per page. */
let pdfjsPromise: Promise<PdfModule> | undefined
let pdfViewerPromise: Promise<ViewerModule> | undefined
/**
 * Load PDF.js from this plugin's Host.
 *
 * The bundle is fetched rather than imported by URL: a Desktop page is served
 * from a custom protocol that does not proxy Host routes for module
 * resolution, while `fetch` is bridged. The fetched text becomes a blob
 * module, and the worker is reached the same way.
 * @returns the module namespace.
 */
/** The viewer layer, loaded only when a feature needs it. */
export function loadPdfViewer() {
  if (pdfViewerPromise === undefined) {
    pdfViewerPromise = (async () => {
      await loadPdfjs()
      const response = await globalThis.fetch(PDFJS_VIEWER_URL)
      if (!response.ok) throw new Error(`${PDFJS_VIEWER_URL}: HTTP ${response.status}`)
      const url = globalThis.URL.createObjectURL(
        new Blob([await response.text()], { type: 'text/javascript' }),
      )
      return import(url)
    })()
    pdfViewerPromise.catch(() => {
      pdfViewerPromise = undefined
    })
  }
  return pdfViewerPromise
}

export function loadPdfjs() {
  if (pdfjsPromise === undefined) {
    pdfjsPromise = (async () => {
      const [code, worker] = await Promise.all([
        globalThis.fetch(PDFJS_URL),
        globalThis.fetch(PDFJS_WORKER_URL),
      ])
      if (!code.ok) throw new Error(`${PDFJS_URL}: HTTP ${code.status}`)
      if (!worker.ok) throw new Error(`${PDFJS_WORKER_URL}: HTTP ${worker.status}`)
      const codeUrl = globalThis.URL.createObjectURL(
        new Blob([await code.text()], { type: 'text/javascript' }),
      )
      const workerUrl = globalThis.URL.createObjectURL(
        new Blob([await worker.text()], { type: 'text/javascript' }),
      )
      const module = await import(codeUrl)
      module.GlobalWorkerOptions.workerSrc = workerUrl
      // `pdf_viewer.mjs` expects the core library on the global; it is loaded on
      // demand, so the search feature costs nothing until it is used.
      globalThis.pdfjsLib = module
      return module
    })()
    pdfjsPromise.catch(() => {
      pdfjsPromise = undefined
    })
  }
  return pdfjsPromise
}
