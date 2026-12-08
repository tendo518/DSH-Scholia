import * as React from 'react'
import { postJson } from './api.js'
import { decodeBase64, loadPdfjs } from './pdf.js'
import { failureOf, type Failure, type PdfDocument, type PdfLoadingTask, type PreviewProps } from './types.js'
import { routes, type PageSize, type PreviewBuild } from '../shared/document.js'

interface OpenedPdf {
  artifact: Omit<PreviewBuild, 'pdfBase64'>
  doc: PdfDocument
  pageSizes: PageSize[]
}

/** Publish the PDF.js document and its build metadata in one state update. */
export function useDocument(
  sessionId: string,
  file: string | undefined,
  content: PreviewProps['content'],
  t: (key: string) => string,
) {
  const [opened, setOpened] = React.useState<OpenedPdf | null>(null)
  const [error, setError] = React.useState<Failure | null>(null)
  const [loading, setLoading] = React.useState(true)
  const displayedTask = React.useRef<PdfLoadingTask | undefined>(undefined)
  const active = React.useRef<AbortController | undefined>(undefined)
  const contentRef = React.useRef(content)
  contentRef.current = content

  const refresh = React.useCallback(async () => {
    if (active.current) return
    if (!file) {
      setError({ message: t('noFile') })
      setLoading(false)
      return
    }
    const request = new AbortController()
    active.current = request
    setLoading(true)
    setError(null)
    let pending: PdfLoadingTask | undefined
    try {
      const { pdfBase64, ...artifact } = await postJson(routes.build, { sessionId, file }, request.signal)
      const pdfjs = await loadPdfjs()
      request.signal.throwIfAborted()
      pending = pdfjs.getDocument({ data: decodeBase64(pdfBase64), useSystemFonts: true })
      const doc = await pending.promise
      const pageSizes: PageSize[] = []
      for (let index = 1; index <= doc.numPages; index++) {
        request.signal.throwIfAborted()
        const page = await doc.getPage(index)
        const { width, height, transform } = page.getViewport({ scale: 1 })
        pageSizes.push({ width, height, transform })
      }
      request.signal.throwIfAborted()
      const previous = displayedTask.current
      displayedTask.current = pending
      pending = undefined
      setOpened({ artifact, doc, pageSizes })
      const owner = contentRef.current
      if (owner?.kind === 'renderer') owner.loaded?.(artifact.version)
      void previous?.destroy().catch(() => undefined)
    } catch (cause) {
      if (request.signal.aborted) return
      const failure = failureOf(cause)
      setError({
        ...failure,
        message: /HTTP 404/.test(failure.message) ? `${t('staleHost')}\n${failure.message}` : failure.message,
      })
      const owner = contentRef.current
      if (!displayedTask.current && owner?.kind === 'renderer') owner.failed?.()
    } finally {
      void pending?.destroy().catch(() => undefined)
      if (active.current === request) {
        active.current = undefined
        setLoading(false)
      }
    }
  }, [file, sessionId, t])

  React.useEffect(() => {
    void refresh()
    return () => {
      active.current?.abort()
      active.current = undefined
      void displayedTask.current?.destroy().catch(() => undefined)
      displayedTask.current = undefined
    }
  }, [refresh])

  return { opened, loading, error, clearError: () => setError(null), refresh }
}
