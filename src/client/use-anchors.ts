import * as React from 'react'
import type { Annotation, PageSize, Placement } from '../shared/document.js'
import type { PdfDocument, TextItem } from './types.js'
import { relocateAnnotation } from './text-geometry.js'

const empty = new Map<string, Placement | null>()

export function useAnchors(
  doc: PdfDocument | null,
  pageSizes: PageSize[],
  annotations: Annotation[],
  version: string | undefined,
  textItemsRef: React.RefObject<Map<number, TextItem[]>>,
) {
  const [located, setLocated] = React.useState<{
    document: PdfDocument
    annotations: Annotation[]
    anchors: Map<string, Placement | null>
  }>()
  React.useEffect(() => {
    if (!doc || !annotations.some((entry) => !version || entry.revision !== version)) return
    const controller = new AbortController()
    const itemsFor = async (page: number) => {
      const cached = textItemsRef.current.get(page)
      if (cached !== undefined) return cached
      try {
        const loaded = await doc.getPage(page)
        const content = await loaded.getTextContent()
        if (!controller.signal.aborted) textItemsRef.current.set(page, content.items ?? [])
        return content.items ?? []
      } catch {
        return []
      }
    }
    void (async () => {
      const anchors = new Map<string, Placement | null>()
      for (const entry of annotations) {
        if (version && entry.revision === version) continue
        const place = await relocateAnnotation(entry, pageSizes, itemsFor, controller.signal).catch(
          () => null,
        )
        if (controller.signal.aborted) return
        anchors.set(entry.id, place)
      }
      setLocated({ document: doc, annotations, anchors })
    })()
    return () => controller.abort()
  }, [doc, pageSizes, annotations, version, textItemsRef])
  return located?.document === doc && located.annotations === annotations ? located.anchors : empty
}
