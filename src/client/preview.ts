import { useDocument } from './use-document.js'
import { useDocumentChanges } from './use-document-changes.js'
import { usePdfSourceLink } from './use-pdf-source-link.js'
import { PdfSourceControl } from './pdf-source-control.js'
import { useAnchors } from './use-anchors.js'
import { useSearch } from './use-search.js'
import { usePageRenderer } from './use-page-renderer.js'
import { useSelection } from './use-selection.js'
import { useOutline } from './use-outline.js'
import { checkTemplate, effectiveTemplate, presets, reviewPrompt, usesField } from './review-prompt.js'
import * as React from 'react'
import { h } from './element.js'
import {
  annotationRecord,
  formatAnnotationsMarkdown,
  locateAnnotations,
  parseAnnotationsMarkdown,
} from './annotations-markdown.js'
import { boundedOffset, startPanelDrag } from './panel-move.js'
import css from './preview.css'
import { describeFailure } from './locale.js'
import { parseFileAddress, postJson } from './api.js'
import { markColor, pageLabelOf, formatPagePosition, icon, shellIsDark, format } from './ui.js'
import {
  routes,
  type Annotation,
  type PageSize,
  type SourceMatch,
  type ReviewPreset,
  type Rect,
  type Placement,
} from '../shared/document.js'
import type { ClientContext, PreviewProps, PageNodes } from './types.js'
/** PDF.js reports NOT_FOUND after the whole document has been searched. */
const FIND_NOT_FOUND = 1
/** Annotations rendered per page of the list. */
const LIST_PAGE = 25
/** Where the invert preference is remembered. */
const TONE_KEY = 'dsh-scholia-page-tone'
/** How long an informational toast stays before fading. */
const TOAST_MS = 3200
/** The submit modifier shown to the user: command on Apple platforms, control elsewhere. */
const SUBMIT_MOD = /Mac|iPhone|iPad/.test(
  `${globalThis.navigator?.platform ?? ''} ${globalThis.navigator?.userAgent ?? ''}`,
)
  ? '⌘'
  : 'Ctrl'

const NO_PAGES: PageSize[] = []

type ReadingPosition = { page: number; progress: number }

function loadReadingPosition(key: string): ReadingPosition | null {
  try {
    const value = JSON.parse(globalThis.sessionStorage.getItem(key) ?? 'null')
    if (
      Number.isSafeInteger(value?.page) &&
      value.page > 0 &&
      Number.isFinite(value.progress) &&
      value.progress >= 0 &&
      value.progress <= 1
    )
      return value
  } catch {
    // Storage may be unavailable, in which case the mounted preview still remembers its position.
  }
  return null
}

function sessionBusy(session?: {
  running: boolean
  awaitingFirstTurn: boolean
  pendingSubmissions: readonly unknown[]
}) {
  return (
    session !== undefined &&
    (session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0)
  )
}

export function createPreview(ctx: ClientContext, t: (key: string) => string) {
  const describe = (error: unknown) => describeFailure(error, t)
  return function DocumentPreview(props: PreviewProps) {
    const sessionId = props.sessionId
    const parsed = parseFileAddress(props.resourceAddress)
    const documentSessionId = parsed?.sessionId ?? sessionId
    const filePath = parsed?.path

    const lifetime = React.useRef<AbortController | null>(null)
    if (lifetime.current === null || lifetime.current.signal.aborted) lifetime.current = new AbortController()
    const mounted = React.useRef(true)
    const scrollRef = React.useRef<HTMLDivElement | null>(null)
    const pagesRef = React.useRef(new Map<number, PageNodes>())
    const observerRef = React.useRef<ResizeObserver | null>(null)
    /** Rows currently drawn in the list, for scrolling one into view. */
    const rowRefs = React.useRef(new Map<string, HTMLElement>())
    const resizeTimer = React.useRef<number | undefined>(undefined)
    const liveWidth = React.useRef(0)
    const resizingWidth = React.useRef(false)
    const panelRef = React.useRef<HTMLDivElement | null>(null)
    const rootRef = React.useRef<HTMLDivElement | null>(null)
    const dragCleanup = React.useRef<(() => void) | null>(null)

    const [notice, setNotice] = React.useState<{ kind: 'error' | 'info'; text: string } | null>(null)
    const [zoom, setZoom] = React.useState(1)
    /** Pages invert in a dark shell; annotation marks never do. */
    /** `auto` follows the shell, `light` and `dark` override it. */
    const [tone, setTone] = React.useState<string>(() => {
      try {
        const stored = globalThis.localStorage?.getItem(TONE_KEY)
        return stored === 'light' || stored === 'dark' ? stored : 'auto'
      } catch {
        return 'auto'
      }
    })
    const [autoDark, setAutoDark] = React.useState(false)
    const [rasterWidth, setRasterWidth] = React.useState(0)
    const [annotations, setAnnotations] = React.useState<Annotation[]>([])
    const [activeId, setActiveId] = React.useState<string | null>(null)
    const [sending, setSending] = React.useState(false)
    const [listLimit, setListLimit] = React.useState(LIST_PAGE)
    const readingPosition = React.useRef<ReadingPosition | null>(null)
    const positionTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const [visiblePage, setVisiblePage] = React.useState(1)
    /** The pages on screen, as pdf.js's visible set defines them. */
    const [visibleRange, setVisibleRange] = React.useState({ first: 1, last: 1 })
    const visibleRangeKey = React.useRef('')

    /** Where each page starts inside the scrollport, measured once per layout. */
    const pageOffsets = React.useRef<{ page: number; top: number; height: number }[]>([])
    const settleLayoutRef = React.useRef<(() => void) | null>(null)
    /** Pending frame for the scroll handler, so scrolling stays cheap. */
    const scrollFrame = React.useRef(0)
    const [outlineOpen, setOutlineOpen] = React.useState(false)
    /** The counter turns into an input, the way a viewer's page box does. */
    const [jumpOpen, setJumpOpen] = React.useState(false)
    const [jumpText, setJumpText] = React.useState('')
    const [panelHeight, setPanelHeight] = React.useState(220)
    const [editorOffset, setEditorOffset] = React.useState<{ x: number; y: number } | null>(null)
    const [listOpen, setListOpen] = React.useState(false)
    const [confirmClear, setConfirmClear] = React.useState(false)
    const [waiting, setWaiting] = React.useState<{
      seq: number
      summary: string
      phase: 'working' | 'queued' | 'done'
    } | null>(null)

    React.useEffect(() => {
      if (lifetime.current?.signal.aborted) lifetime.current = new AbortController()
      mounted.current = true
      return () => {
        mounted.current = false
        lifetime.current?.abort()
        observerRef.current?.disconnect()
        globalThis.cancelAnimationFrame?.(scrollFrame.current)
        globalThis.clearTimeout(resizeTimer.current)
        dragCleanup.current?.()
      }
    }, [])

    /** Load the annotation store for this file. */
    const loadAnnotations = React.useCallback(async () => {
      if (typeof filePath !== 'string' || filePath.length === 0) return
      try {
        const value = await postJson(
          routes.annotations,
          { action: 'list', sessionId: documentSessionId, file: filePath },
          lifetime.current!.signal,
        )
        if (mounted.current) setAnnotations(Array.isArray(value.annotations) ? value.annotations : [])
      } catch {
        // An empty store is not an error worth showing.
      }
    }, [filePath, documentSessionId])

    const {
      opened,
      loading: busy,
      error,
      clearError,
      refresh,
    } = useDocument(documentSessionId, filePath, props.content, t)
    const built = opened?.artifact
    const doc = opened?.doc ?? null
    const pageSizes = opened?.pageSizes ?? NO_PAGES
    const openedVersion = built?.version
    const changed = useDocumentChanges(documentSessionId, filePath, openedVersion, busy)
    React.useEffect(() => {
      void loadAnnotations()
    }, [loadAnnotations])
    const pdfSource = usePdfSourceLink(documentSessionId, filePath, openedVersion, built?.pdfDigest)
    const linkedPdfSource = pdfSource.current?.phase === 'linked' ? pdfSource.current.link : undefined
    const sourceMap = built?.sourceMap ?? linkedPdfSource?.kind
    // The same browser tab can reopen a document under a new draft session ID.
    const positionKey = built?.file ? `dsh-scholia-position:${built.file}` : undefined
    const reportError = React.useCallback(
      (error: unknown) => setNotice({ kind: 'error', text: describe(error) }),
      [],
    )
    const { textItemsRef, spanRef, textLayerVersion } = usePageRenderer({
      doc,
      pageSizes,
      pagesRef,
      width: rasterWidth,
      zoom,
      visibleRange,
      visiblePage,
      onError: reportError,
    })
    const anchors = useAnchors(doc, pageSizes, annotations, openedVersion, textItemsRef)
    /** The latest relocation results, for work started outside a render. */
    const anchorsRef = React.useRef(anchors)
    anchorsRef.current = anchors
    const agentBusy = props.useSession?.(sessionBusy) ?? false
    const reviewBusy = agentBusy || (waiting !== null && waiting.phase !== 'done')
    const openMarks = annotations.filter((entry) => entry.status === 'open')
    const relocating = openMarks.some((entry) => entry.revision !== openedVersion && !anchors.has(entry.id))
    const available = openMarks.filter((entry) => entry.revision === openedVersion || anchors.get(entry.id))
    const sendBlock = reviewBusy
      ? t('reviewBusy')
      : !opened || busy
        ? t('previewUpdating')
        : relocating
          ? t('relocatingMarks')
          : available.length === 0
            ? t(openMarks.length ? 'noLocatedMarks' : 'nothingToSend')
            : undefined
    const latestReview = React.useRef({ version: openedVersion, sendBlock })
    latestReview.current = { version: openedVersion, sendBlock }

    const { outline, pageLabels } = useOutline(doc)
    const { searchOpen, setSearchOpen, searchText, setSearchText, searchCount, findByPage, closeSearch } =
      useSearch(doc, spanRef, textLayerVersion, goToPage, reportError)
    const {
      mode,
      setMode,
      draft,
      setDraft,
      draftText,
      setDraftText,
      editing,
      setEditing,
      hover,
      setHover,
      paint,
      pendingSelection,
      setPendingSelection,
      cancelTool,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      captureSelection,
      annotatePendingSelection,
    } = useSelection(pageSizes, pagesRef, textItemsRef)
    const [preset, setPreset] = React.useState<ReviewPreset | ''>('')
    const [batchRequest, setBatchRequest] = React.useState('')
    const profile = built?.reviewConfig
    const template = React.useMemo(() => effectiveTemplate(profile, preset || undefined), [profile, preset])
    const onDemandImages = profile?.reviewOnDemandImages !== false
    const needsSource = usesField(
      template.annotation,
      'location',
      'sourceStatus',
      'sourceFile',
      'sourceLine',
      'sourceColumn',
      'snippet',
    )
    const capture = React.useRef<{
      draft: typeof draft
      revision?: string
      pageCount: number
    } | null>(null)
    React.useLayoutEffect(() => {
      if (!draft || draft.live) {
        capture.current = null
        return
      }
      if (!doc || capture.current?.draft === draft) return
      capture.current = {
        draft,
        revision: openedVersion,
        pageCount: doc.numPages,
      }
    }, [draft, doc, openedVersion])
    const editingId = editing?.id
    React.useLayoutEffect(() => setEditorOffset(null), [draft, editingId])

    function editorStyle(rect?: Rect) {
      const translate = editorOffset ? `${editorOffset.x}px ${editorOffset.y}px` : undefined
      if (!rect) return { left: '8px', top: '8px', translate }
      return {
        left: `${Math.min(rect.x, 0.55) * 100}%`,
        ...(rect.y + rect.h > 0.55
          ? { bottom: `${(1 - rect.y) * 100}%` }
          : { top: `${(rect.y + rect.h) * 100}%` }),
        translate,
      }
    }

    function moveEditor(event: React.PointerEvent<HTMLDivElement>) {
      const offset = editorOffset ?? { x: 0, y: 0 }
      startPanelDrag(event, ({ panel, x, y }) => {
        const view = scrollRef.current?.getBoundingClientRect()
        if (!view) return
        setEditorOffset({
          x:
            offset.x +
            view.left -
            panel.left +
            boundedOffset(panel.left + x, view.left, view.width, panel.width),
          y:
            offset.y +
            view.top -
            panel.top +
            boundedOffset(panel.top + y, view.top, view.height, panel.height),
        })
      })
    }
    /** Update page geometry immediately and defer PDF rasterization until idle. */
    const attachScroll = React.useCallback(
      (node: HTMLDivElement | null) => {
        scrollRef.current = node
        props.scrollportRef?.(node)
        observerRef.current?.disconnect()
        globalThis.clearTimeout(resizeTimer.current)
        liveWidth.current = 0
        resizingWidth.current = false
        if (node === null || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(([entry]) => {
          const value = entry.contentRect.width
          globalThis.clearTimeout(resizeTimer.current)
          if (value <= 0) {
            liveWidth.current = 0
            return
          }
          if (value !== liveWidth.current) {
            resizingWidth.current = true
            liveWidth.current = value
            node.style.setProperty('--scholia-available-width', String(value))

            // Keep the reader's anchor in place with one page measurement.
            // The full offset table is refreshed after the resize settles.
            const position = readingPosition.current
            const anchor = position && pagesRef.current.get(position.page)?.wrap
            if (anchor) {
              const box = anchor.getBoundingClientRect()
              const delta = box.top - node.getBoundingClientRect().top + box.height * position.progress
              if (Math.abs(delta) >= 1) node.scrollTop += delta
            }
          }
          resizeTimer.current = globalThis.setTimeout(() => {
            resizingWidth.current = false
            settleLayoutRef.current?.()
            setRasterWidth(value)
          }, 120)
        })
        observer.observe(node)
        observerRef.current = observer
      },
      [props.scrollportRef],
    )

    /** Keep the reveal limit sane as the list grows or shrinks. */
    React.useEffect(() => {
      setListLimit((previous) => Math.max(LIST_PAGE, Math.min(previous, annotations.length)))
    }, [annotations.length])

    /** A pending confirmation must not outlive what it asks about. */
    React.useEffect(() => {
      if (annotations.length === 0) setConfirmClear(false)
    }, [annotations.length])

    /** Track the shell's own appearance while the tone is automatic. */
    React.useEffect(() => {
      if (tone !== 'auto') return
      const read = () => setAutoDark(shellIsDark(rootRef.current))
      read()
      const observer = new globalThis.MutationObserver(read)
      observer.observe(globalThis.document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'style'],
      })
      const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
      media?.addEventListener?.('change', read)
      return () => {
        observer.disconnect()
        media?.removeEventListener?.('change', read)
      }
    }, [tone])

    /** Informational toasts dismiss themselves; errors wait for the user. */
    React.useEffect(() => {
      if (notice === null || notice.kind === 'error') return
      const handle = globalThis.setTimeout(() => setNotice(null), TOAST_MS)
      return () => globalThis.clearTimeout(handle)
    }, [notice])

    React.useEffect(() => {
      if (waiting === null || waiting.phase !== 'done') return
      const handle = globalThis.setTimeout(() => setWaiting(null), 6000)
      return () => globalThis.clearTimeout(handle)
    }, [waiting])

    React.useEffect(() => {
      if (waiting === null || waiting.phase === 'done') return
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout>
      async function check() {
        const activity = await postJson(routes.status, { sessionId }, controller.signal).catch(() => null)
        if (controller.signal.aborted) return
        if (activity && waiting && activity.seq > waiting.seq) {
          setWaiting({
            ...waiting,
            seq: activity.seq,
            phase: activity.status === 'idle' ? 'done' : 'working',
          })
        } else {
          timer = globalThis.setTimeout(check, 1250)
        }
      }
      void check()
      return () => {
        controller.abort()
        globalThis.clearTimeout(timer)
      }
    }, [sessionId, waiting])

    /**
     * Bring one annotation's row into view.
     *
     * A mark on the page and its row in the list are the same thing seen twice,
     * so selecting a mark should show its row — but only for a list the user has
     * open. Unfolding the panel because a mark was clicked would move the page
     * under the pointer, which is the opposite of help.
     * @param id - the annotation to reveal.
     */
    const revealRow = React.useCallback(
      (id: string) => {
        setActiveId(id)
        if (!listOpen) return
        const total = annotations.findIndex((entry) => entry.id === id)
        if (total >= 0 && total >= listLimit) setListLimit(total + 1)
        globalThis.setTimeout(() => {
          rowRefs.current.get(id)?.scrollIntoView({ block: 'nearest' })
        }, 0)
      },
      [annotations, listLimit, listOpen],
    )

    /**
     * Measure where each page starts inside the scrollport.
     *
     * Read once, when the layout changes — not on every scroll event. A scroll
     * handler that calls `getBoundingClientRect` on every page forces layout on
     * every frame, which is exactly what a viewer must not do.
     */
    const measurePages = React.useCallback(() => {
      const scroller = scrollRef.current
      if (scroller === null) return
      const origin = scroller.getBoundingClientRect().top - scroller.scrollTop
      const offsets = []
      for (const [page, entry] of pagesRef.current) {
        const node = entry.wrap
        if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') continue
        const box = node.getBoundingClientRect()
        offsets.push({ page, top: box.top - origin, height: box.height })
      }
      offsets.sort((left, right) => left.top - right.top)
      pageOffsets.current = offsets
      // A short final page needs enough scroll range to reach the same reading
      // position as every other page, including when the outline narrows it.
      const last = offsets[offsets.length - 1]
      const space = last && offsets.length > 1 ? Math.max(0, scroller.clientHeight - last.height) : 0
      scroller.style.setProperty('--scholia-end-space', `${space}px`)
    }, [])

    const saveReadingPosition = React.useCallback(() => {
      if (!positionKey || !readingPosition.current) return
      try {
        globalThis.sessionStorage.setItem(positionKey, JSON.stringify(readingPosition.current))
      } catch {
        // Storage is optional for position recovery across preview mounts.
      }
    }, [positionKey])
    React.useEffect(() => {
      globalThis.addEventListener?.('pagehide', saveReadingPosition)
      return () => {
        globalThis.removeEventListener?.('pagehide', saveReadingPosition)
        globalThis.clearTimeout(positionTimer.current)
        saveReadingPosition()
      }
    }, [saveReadingPosition])

    /**
     * The page under the top of the viewport.
     *
     * The rule every viewer uses: walk the pages in order and keep the last one
     * that starts at or above the reader's eye line. Pages are measured, so this
     * is arithmetic — no layout, no per-scroll measurement.
     */
    const trackVisiblePage = React.useCallback(() => {
      const scroller = scrollRef.current
      if (scroller === null) return
      if (pageOffsets.current.length === 0) measurePages()
      const offsets = pageOffsets.current
      if (offsets.length === 0) return
      const eye = scroller.scrollTop + 8
      let found = offsets[0]
      for (const entry of offsets) {
        if (entry.top > eye) break
        found = entry
      }
      setVisiblePage(found.page)
      const progress = Math.min(1, Math.max(0, (scroller.scrollTop - found.top) / Math.max(1, found.height)))
      readingPosition.current = { page: found.page, progress }
      globalThis.clearTimeout(positionTimer.current)
      positionTimer.current = globalThis.setTimeout(saveReadingPosition, 180)

      // The pages actually on screen, the way pdf.js defines them: whatever
      // intersects the scrollport, not a single "current" page.
      const top = scroller.scrollTop
      const bottom = top + scroller.clientHeight
      let first = 0
      let last = 0
      for (const entry of offsets) {
        if (entry.top >= bottom) break
        if (entry.top + entry.height <= top) continue
        if (first === 0) first = entry.page
        last = entry.page
      }
      const rangeKey = `${first}:${last}`
      if (rangeKey !== visibleRangeKey.current) {
        visibleRangeKey.current = rangeKey
        setVisibleRange({ first, last })
      }
    }, [measurePages, saveReadingPosition])

    /** Persist one annotation from the composer. */
    const saveLock = React.useRef(false)
    const submitDraft = React.useCallback(async () => {
      if (draft === null) return
      const comment = draftText.trim()
      if (comment.length === 0 || saveLock.current) return
      saveLock.current = true
      try {
        const pending = capture.current?.draft === draft ? capture.current : null
        const value = await postJson(
          routes.annotations,
          {
            action: 'add',
            sessionId: documentSessionId,
            file: filePath,
            pageCount: pending?.pageCount ?? doc?.numPages,
            annotations: [{ ...draft, comment, revision: pending?.revision }],
          },
          lifetime.current!.signal,
        )
        if (!mounted.current) return
        setAnnotations(Array.isArray(value.annotations) ? value.annotations : [])
        // The mark appears on the page with its own colour, which is the
        // feedback; unfolding the panel here would move the page under the
        // pointer for something the user can already see.
        const created = Array.isArray(value.created) ? value.created[0] : undefined
        if (created !== undefined) revealRow(created.id)
        setDraft(null)
        setDraftText('')
      } catch (failure) {
        setNotice({ kind: 'error', text: describe(failure) })
      } finally {
        saveLock.current = false
      }
    }, [draft, draftText, documentSessionId, filePath, doc, lifetime, revealRow])

    /** Change one annotation's status or delete it. */
    const act = React.useCallback(
      async (action: 'delete' | 'update', id: string, patch?: { comment: string }) => {
        try {
          const payload =
            action === 'delete'
              ? { action: 'delete', sessionId: documentSessionId, file: filePath, ids: [id] }
              : { action: 'update', sessionId: documentSessionId, file: filePath, id, patch }
          const value = await postJson(routes.annotations, payload, lifetime.current!.signal)
          if (!mounted.current) return
          setAnnotations(Array.isArray(value.annotations) ? value.annotations : [])
          if (action === 'delete' && activeId === id) setActiveId(null)
        } catch (failure) {
          setNotice({ kind: 'error', text: describe(failure) })
        }
      },
      [documentSessionId, filePath, activeId, lifetime],
    )

    /** Where a mark sits now: its recorded place, or wherever its quote moved to. */
    const placedOf = React.useCallback(
      (entry: Annotation): Placement => ({
        page: anchors.get(entry.id)?.page ?? entry.page,
        rects: anchors.get(entry.id)?.rects ?? entry.rects,
      }),
      [anchors],
    )

    /** Map located marks back to source lines, the way a review does. */
    const locate = React.useCallback(
      async (queries: Placement[]): Promise<SourceMatch[]> => {
        if (!sourceMap || !openedVersion || queries.length === 0) return []
        try {
          const sizes: Record<string, PageSize> = {}
          pageSizes.forEach((size, index) => {
            sizes[String(index + 1)] = size
          })
          const resolved = await postJson(
            routes.resolve,
            {
              sessionId: documentSessionId,
              file: filePath,
              absoluteSourcePaths: documentSessionId !== sessionId,
              pageSizes: sizes,
              version: openedVersion,
              ...(linkedPdfSource ? { sourceLink: linkedPdfSource.id, pdfDigest: built?.pdfDigest } : {}),
              annotations: queries,
            },
            lifetime.current!.signal,
          )
          if (resolved.sourceLinkUnavailable) pdfSource.invalidate()
          return resolved.matches
        } catch {
          // Without a mapping the text still carries page, rectangles and quote.
          return []
        }
      },
      [
        sourceMap,
        openedVersion,
        pageSizes,
        documentSessionId,
        filePath,
        sessionId,
        linkedPdfSource,
        built,
        pdfSource,
      ],
    )

    /** Every annotation as Markdown, each located against the open PDF first. */
    const markdown = React.useCallback(async () => {
      // Relocation runs in the background; give marks still moving a moment to settle.
      for (const deadline = Date.now() + 3000; Date.now() < deadline; ) {
        const moving = annotations.filter(
          (entry) => entry.revision !== openedVersion && !anchorsRef.current.has(entry.id),
        )
        if (moving.length === 0) break
        await new Promise((resolve) => globalThis.setTimeout(resolve, 100))
      }
      if (!mounted.current) return null
      const { located, queries } = locateAnnotations(annotations, openedVersion, anchorsRef.current)
      const matches = await locate(queries)
      if (!mounted.current) return null
      return formatAnnotationsMarkdown(
        {
          document: (filePath ?? built?.file ?? '').split(/[\\/]/).pop() ?? '',
          pageCount: pageSizes.length || built?.pageCount || 0,
          pdfDigest: built?.pdfDigest,
          sourceMap,
        },
        located.map((item, index) => annotationRecord(item, matches[index], pageSizes)),
      )
    }, [annotations, openedVersion, built, filePath, pageSizes, sourceMap, locate])

    /** Copy every annotation as Markdown. */
    const exportReview = React.useCallback(async () => {
      try {
        const clipboard = globalThis.navigator?.clipboard
        if (!clipboard) throw new Error(t('copyUnavailable'))
        const text = markdown()
        if (typeof globalThis.ClipboardItem !== 'undefined' && clipboard.write) {
          // Start the write inside the click: locating the marks takes longer
          // than a browser's memory of the gesture.
          await clipboard.write([
            new globalThis.ClipboardItem({
              'text/plain': text.then((value) => new Blob([value ?? ''], { type: 'text/plain' })),
            }),
          ])
        } else await clipboard.writeText((await text) ?? '')
        if (mounted.current) setNotice({ kind: 'info', text: t('exported') })
      } catch (failure) {
        if (mounted.current) setNotice({ kind: 'error', text: describe(failure) })
      }
    }, [markdown, t])

    /** Save the same Markdown as a file named after the document. */
    const downloadReview = React.useCallback(async () => {
      try {
        const text = await markdown()
        if (text === null || !mounted.current) return
        const name = `${(built?.file ?? filePath ?? 'annotations').split(/[\\/]/).pop()}.annotations.md`
        const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
        const link = globalThis.document.createElement('a')
        link.href = url
        link.download = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        link.click()
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
        setNotice({ kind: 'info', text: t('exportedFile') })
      } catch (failure) {
        if (mounted.current) setNotice({ kind: 'error', text: describe(failure) })
      }
    }, [markdown, built, filePath, t])

    const importRef = React.useRef<HTMLInputElement | null>(null)

    /** Add the annotations an export describes, skipping the ones already here. */
    const importReview = React.useCallback(
      async (file: File | undefined) => {
        if (!file) return
        try {
          const parsed = parseAnnotationsMarkdown(await file.text())
          if (!mounted.current) return
          if (parsed.records.length === 0) throw new Error(t('importNothing'))
          // A position is exact only on the PDF it was located against.
          // Elsewhere a quoted mark follows its text instead.
          const same = parsed.pdfDigest !== undefined && parsed.pdfDigest === built?.pdfDigest
          const value = await postJson(
            routes.annotations,
            {
              action: 'import',
              sessionId: documentSessionId,
              file: filePath,
              pageCount: pageSizes.length || built?.pageCount,
              annotations: parsed.records.map((record) => ({
                ...record,
                revision:
                  record.location !== 'lost' && record.location !== 'pending' && (same || !record.quote)
                    ? openedVersion
                    : undefined,
              })),
            },
            lifetime.current!.signal,
          )
          if (!mounted.current) return
          setAnnotations(Array.isArray(value.annotations) ? value.annotations : [])
          const count = value.created?.length ?? 0
          setNotice({
            kind: 'info',
            text: count
              ? format(t(value.skipped ? 'importedSkipped' : 'imported'), { count, skipped: value.skipped })
              : format(t('importDuplicates'), { count: parsed.records.length }),
          })
        } catch (failure) {
          if (mounted.current) setNotice({ kind: 'error', text: describe(failure) })
        }
      },
      [built, documentSessionId, filePath, openedVersion, pageSizes.length, t],
    )

    /** Delete every annotation for this file, after the user confirms. */
    const clearAll = React.useCallback(async () => {
      const ids = annotations.map((entry) => entry.id)
      if (ids.length === 0) return
      try {
        const value = await postJson(
          routes.annotations,
          { action: 'delete', sessionId: documentSessionId, file: filePath, ids },
          lifetime.current!.signal,
        )
        if (!mounted.current) return
        setAnnotations(Array.isArray(value.annotations) ? value.annotations : [])
        // Clearing empties the panel, so the list folds away with its content.
        setListOpen(false)
        setActiveId(null)
        setEditing(null)
        setDraft(null)
        setConfirmClear(false)
      } catch (failure) {
        if (mounted.current) setNotice({ kind: 'error', text: describe(failure) })
      }
    }, [annotations, documentSessionId, filePath, lifetime])

    /** Persist an edited comment and close the editor. */
    const saveEdit = React.useCallback(async () => {
      if (editing === null || editing.text.trim().length === 0) return
      await act('update', editing.id, { comment: editing.text.trim() })
      if (mounted.current) setEditing(null)
    }, [editing, act])

    /** Queue the open annotations as one prompt for the agent. */
    const sendLock = React.useRef(false)

    async function sendToAgent() {
      if (sendLock.current || sendBlock) return
      const open = available
      const source = ctx.uiSession?.adapter?.current
      const snapshot = source?.getSnapshot()
      const session = snapshot?.hooks?.session
      if (snapshot?.key !== sessionId || !session) {
        setNotice({ kind: 'error', text: t('noSession') })
        return
      }
      if (sessionBusy(session.getSnapshot?.())) return
      try {
        checkTemplate(template)
      } catch (failure) {
        setNotice({ kind: 'error', text: `${t('sendFailed')}: ${describe(failure)}` })
        return
      }
      sendLock.current = true
      setSending(true)
      // Map each mark back to a source line, so the agent edits a known
      // place instead of inferring one from page coordinates.
      // The rectangle recorded at creation time goes stale as soon as the
      // document reflows; the re-anchored one is where the mark really is.
      const matches = needsSource ? await locate(open.map(placedOf)) : []

      const pageCount = pageSizes.length || built?.pageCount || 0

      setNotice(null)
      try {
        const signal = lifetime.current!.signal
        const baseline = await postJson(routes.status, { sessionId }, signal).catch(() => undefined)
        const current = latestReview.current
        if (
          current.version !== openedVersion ||
          current.sendBlock ||
          baseline?.status === 'running' ||
          sessionBusy(session.getSnapshot?.()) ||
          source?.getSnapshot()?.key !== sessionId
        )
          return
        const text = reviewPrompt(
          {
            filePath: built?.file ?? filePath ?? '',
            pdfPath: built?.retainedPdfPath ?? (changed ? '' : built?.pdfPath),
            pageCount,
            open,
            matches,
            placedOf,
            sourceMap,
            request: batchRequest,
            onDemandImages,
          },
          template,
        )
        const result = await session.prompt([{ type: 'text', text }], 'queue', signal)
        if (!result?.ok)
          throw new Error(`${result?.error?.code ?? 'prompt'}: ${result?.error?.message ?? 'failed'}`)

        if (!mounted.current) return
        const sentIds = new Set(open.map((entry) => entry.id))
        // Retire the accepted batch while leaving new work in the annotation panel.
        const cleared = await postJson(
          routes.annotations,
          {
            action: onDemandImages ? 'archive' : 'delete',
            sessionId: documentSessionId,
            file: filePath,
            ids: [...sentIds],
          },
          lifetime.current!.signal,
        ).catch(() => undefined)
        if (cleared !== undefined && mounted.current) {
          setAnnotations((current) => current.filter((entry) => !sentIds.has(entry.id)))
        }
        setActiveId((id) => (id && sentIds.has(id) ? null : id))
        setEditing((edit) => (edit && sentIds.has(edit.id) ? null : edit))
        setBatchRequest('')
        setWaiting({
          summary: format(t('sentSummary'), {
            count: open.length,
            mapped: matches.filter((m) => m.line).length,
          }),
          seq: baseline?.seq ?? 0,
          phase: 'queued',
        })
      } catch (failure) {
        if (mounted.current) setNotice({ kind: 'error', text: `${t('sendFailed')}: ${describe(failure)}` })
      } finally {
        sendLock.current = false
        if (mounted.current) setSending(false)
      }
    }

    /** Drag the panel's top edge to change how much room it takes. */
    function startResize(event: React.PointerEvent<HTMLDivElement>) {
      event.preventDefault()
      const grip = event.currentTarget
      const startY = event.clientY
      const startHeight = panelRef.current?.getBoundingClientRect().height ?? panelHeight
      const ceiling = Math.max(160, (rootRef.current?.clientHeight ?? 640) * 0.62)
      const root = rootRef.current
      let latest = startHeight

      grip.setPointerCapture?.(event.pointerId)
      if (root !== null) root.dataset.resizing = 'true'

      // The panel is resized through the DOM while the pointer moves: a state
      // update per frame would re-render every row and mark, and the edge
      // would trail the cursor. React hears about it once, on release.
      const move = (moveEvent: PointerEvent) => {
        latest = Math.min(ceiling, Math.max(96, startHeight - (moveEvent.clientY - startY)))
        if (panelRef.current !== null) panelRef.current.style.height = `${latest}px`
      }
      const stop = () => {
        grip.removeEventListener('pointermove', move)
        grip.removeEventListener('pointerup', stop)
        grip.removeEventListener('pointercancel', stop)
        if (root !== null) delete root.dataset.resizing
        dragCleanup.current = null
        setPanelHeight(latest)
      }

      dragCleanup.current = stop
      grip.addEventListener('pointermove', move)
      grip.addEventListener('pointerup', stop)
      grip.addEventListener('pointercancel', stop)
    }

    /** The number printed on a page, or undefined when it matches the index. */
    const printedLabel = (page: number) => pageLabelOf(pageLabels, page)

    /**
     * Jump to whatever the reader typed.
     *
     * A viewer's page box accepts both worlds: the number printed on the page
     * and the physical index, which are different as soon as a document numbers
     * its front matter. A printed label wins, because it is what the reader is
     * looking at.
     * @param text - what was typed.
     */
    function jumpTo(text: string) {
      const typed = String(text ?? '')
        .trim()
        .toLowerCase()
      setJumpOpen(false)
      setJumpText('')
      if (typed.length === 0 || typed === jumpPage.trim().toLowerCase()) return
      const byLabel =
        pageLabels === null ? -1 : pageLabels.findIndex((label) => String(label).toLowerCase() === typed)
      if (byLabel >= 0) {
        goToPage(byLabel + 1)
        return
      }
      if (/^\d+$/.test(typed)) goToPage(Number(typed))
    }

    /**
     * Scroll by one screen, the way a browser does.
     *
     * Chromium scrolls `kMinFractionToStepWhenPaging` (0.875) of the viewport so
     * that a line of text is never lost between two presses; the PDF viewer is
     * expected to match that, and so is this one.
     * @param direction - 1 for forward, -1 for back.
     */
    function scrollByScreen(direction: number) {
      const scroller = scrollRef.current
      if (scroller === null) return
      scroller.scrollBy?.({ top: direction * scroller.clientHeight * 0.875, behavior: 'smooth' })
    }

    /** Jump to one end of the document. */
    function scrollToEnd(end: 'end' | 'start') {
      const scroller = scrollRef.current
      if (scroller === null) return
      scroller.scrollTo?.({ top: end === 'end' ? scroller.scrollHeight : 0, behavior: 'smooth' })
    }

    /** Scroll the preview to one page, clamped to the document. */
    function goToPage(page: number) {
      const total = pageSizes.length || built?.pageCount || 0
      if (!(page >= 1) || (total > 0 && page > total)) return
      measurePages()
      const target = pageOffsets.current.find((entry) => entry.page === page)
      if (target && scrollRef.current) {
        scrollRef.current.scrollTop = target.top
        trackVisiblePage()
      }
    }

    // Page dimensions are committed with the new PDF. Restore before the next
    // paint, before a clamped scroll event can replace the saved position.
    const settleLayout = React.useCallback(() => {
      const scroller = scrollRef.current
      if (!scroller || !pageSizes.length || liveWidth.current <= 0) {
        pageOffsets.current = []
        return
      }
      measurePages()
      const position = readingPosition.current ?? (positionKey ? loadReadingPosition(positionKey) : null)
      if (position) {
        const page = Math.min(position.page, pageSizes.length)
        const target = pageOffsets.current.find((entry) => entry.page === page)
        if (target)
          scroller.scrollTop = target.top + target.height * (page === position.page ? position.progress : 0)
      }
      trackVisiblePage()
    }, [pageSizes.length, positionKey, measurePages, trackVisiblePage])
    React.useLayoutEffect(() => {
      settleLayoutRef.current = settleLayout
      settleLayout()
    }, [pageSizes, zoom, settleLayout])

    const openCount = openMarks.length
    const totalPages = pageSizes.length > 0 ? pageSizes.length : (built?.pageCount ?? 0)
    const jumpPage = printedLabel(visiblePage) ?? String(visiblePage)
    const hasPrintedLabels = React.useMemo(
      () => pageLabels?.some((label, index) => label !== String(index + 1)) ?? false,
      [pageLabels],
    )
    const pageCounterWidth = `${String(totalPages).length * 2 + (hasPrintedLabels ? 13 : 6)}ch`
    const pagePosition = formatPagePosition(visiblePage, totalPages, pageLabels)

    const refreshBlocked = draft !== null || editing !== null || sending
    const refreshButton =
      opened && (changed || busy || error)
        ? h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn dsh-scholia-refresh',
              disabled: busy || refreshBlocked,
              title: refreshBlocked ? t('finishAnnotationBeforeRefresh') : undefined,
              onClick: () => {
                if (!sendLock.current && !refreshBlocked) void refresh()
              },
            },
            t(busy ? 'refreshingPdf' : error ? 'rebuild' : built?.pdfDigest ? 'refreshPdf' : 'refreshSource'),
          )
        : null

    const toolbar = h(
      'div',
      { className: 'dsh-scholia-bar' },
      h(
        'span',
        { className: 'dsh-scholia-pager-center' },
        totalPages > 1
          ? h(
              'span',
              { className: 'dsh-scholia-pager' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-btn',
                  title: t('previousPage'),
                  'aria-label': t('previousPage'),
                  disabled: visiblePage <= 1,
                  onClick: () => goToPage(visiblePage - 1),
                },
                icon('left'),
              ),
              h(
                'span',
                { className: 'dsh-scholia-page-slot', style: { inlineSize: pageCounterWidth } },
                jumpOpen
                  ? h('input', {
                      className: 'dsh-scholia-jump',
                      type: 'text',
                      inputMode: hasPrintedLabels ? 'text' : 'numeric',
                      autoFocus: true,
                      value: jumpText,
                      'aria-label': t('jumpToPage'),
                      onFocus: (event) => event.currentTarget.select(),
                      onChange: (event) => setJumpText(event.target.value),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') jumpTo(jumpText)
                        if (event.key === 'Escape') {
                          setJumpOpen(false)
                          setJumpText('')
                        }
                      },
                      onBlur: () => jumpTo(jumpText),
                    })
                  : h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-scholia-pagebtn',
                        title: `${t('jumpToPage')} · ${format(t('pagePosition'), { position: pagePosition })}`,
                        'aria-label': `${t('jumpToPage')} · ${format(t('pagePosition'), { position: pagePosition })}`,
                        onClick: () => {
                          setJumpText(jumpPage)
                          setJumpOpen(true)
                        },
                      },
                      pagePosition,
                    ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-btn',
                  title: t('nextPage'),
                  'aria-label': t('nextPage'),
                  disabled: visiblePage >= totalPages,
                  onClick: () => goToPage(visiblePage + 1),
                },
                icon('right'),
              ),
            )
          : totalPages > 0
            ? h('span', { className: 'dsh-scholia-muted' }, formatPagePosition(1, totalPages, pageLabels))
            : null,
      ),

      h(
        'span',
        { className: 'dsh-scholia-tools' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-scholia-btn',
            'data-active': outlineOpen ? 'true' : 'false',
            'aria-label': t('outlineShow'),
            'aria-expanded': outlineOpen,
            title: outlineOpen ? t('outlineHide') : t('outlineShow'),
            onClick: () => setOutlineOpen((open) => !open),
          },
          icon('outline'),
          t('outlineShow'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-scholia-btn',
            'data-active': searchOpen ? 'true' : 'false',
            'aria-label': t('search'),
            'aria-expanded': searchOpen,
            title: searchOpen ? t('searchClose') : `${t('searchPlaceholder')} (${SUBMIT_MOD}+F)`,
            onClick: () => {
              if (searchOpen) closeSearch()
              else setSearchOpen(true)
            },
          },
          icon('search'),
          t('search'),
        ),
        h('span', { className: 'dsh-scholia-divider' }),
        h(
          'span',
          { className: 'dsh-scholia-zoom' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn',
              title: t('zoomOut'),
              'aria-label': t('zoomOut'),
              disabled: zoom <= 0.5,
              onClick: () => setZoom((value) => Math.max(0.5, Math.round((value - 0.1) * 10) / 10)),
            },
            icon('zoomOut'),
          ),
          h('span', { className: 'dsh-scholia-muted' }, `${Math.round(zoom * 100)}%`),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn',
              title: t('zoomIn'),
              'aria-label': t('zoomIn'),
              disabled: zoom >= 2.5,
              onClick: () => setZoom((value) => Math.min(2.5, Math.round((value + 0.1) * 10) / 10)),
            },
            icon('zoomIn'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn',
              title: t('fit'),
              'aria-label': t('fit'),
              onClick: () => setZoom(1),
            },
            icon('fit'),
          ),
        ),
        h(
          'select',
          {
            className: 'dsh-scholia-appearance',
            title: t('toneHint'),
            'aria-label': t('toneHint'),
            value: tone,
            onChange: (event) => {
              const option = event.currentTarget.value
              setTone(option)
              try {
                globalThis.localStorage?.setItem(TONE_KEY, option)
              } catch {
                // A blocked storage just loses the preference.
              }
            },
          },
          h('option', { value: 'auto' }, t('toneAuto')),
          h('option', { value: 'light' }, t('toneLight')),
          h('option', { value: 'dark' }, t('toneDark')),
        ),
      ),
    )

    const waitingBar =
      waiting === null
        ? null
        : h(
            'div',
            {
              className: 'dsh-scholia-wait',
              'data-phase': waiting.phase,
              role: 'status',
            },
            h(
              'span',
              { className: 'dsh-scholia-wait-label' },
              waiting.phase === 'done'
                ? t('waitingDone')
                : waiting.phase === 'working'
                  ? t('waitingWorking')
                  : t('waitingQueued'),
              ' · ',
              waiting.summary,
            ),
            h(
              'div',
              { className: 'dsh-scholia-wait-track' },
              h('div', { className: 'dsh-scholia-wait-fill' }),
            ),
          )

    /** Transient messages float over the document so they never reflow it. */
    const toasts = h(
      'div',
      { className: 'dsh-scholia-toasts' },
      error === null
        ? null
        : h(
            'div',
            { className: 'dsh-scholia-toast', 'data-kind': 'error', role: 'alert' },
            h(
              'div',
              { className: 'dsh-scholia-toast-body' },
              h('div', { style: { fontWeight: 600 } }, t('failed')),
              h('div', { className: 'dsh-scholia-diag' }, error.message),
              opened
                ? null
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-scholia-btn',
                      disabled: busy,
                      onClick: () => void refresh(),
                    },
                    t('rebuild'),
                  ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-scholia-disclosure',
                title: t('dismiss'),
                'aria-label': t('dismiss'),
                onClick: clearError,
              },
              icon('close'),
            ),
          ),
      notice === null
        ? null
        : h(
            'div',
            {
              className: 'dsh-scholia-toast',
              'data-kind': notice.kind,
              role: notice.kind === 'error' ? 'alert' : 'status',
            },
            h('div', { className: 'dsh-scholia-toast-body' }, notice.text),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-scholia-disclosure',
                title: t('dismiss'),
                'aria-label': t('dismiss'),
                onClick: () => setNotice(null),
              },
              icon('close'),
            ),
          ),
    )

    /** The annotate affordance, anchored to the text the user just selected. */
    const selectionAction =
      pendingSelection === null
        ? null
        : h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-selbtn',
              style:
                pendingSelection.box.y + pendingSelection.box.h > 0.55
                  ? {
                      left: `${Math.min(pendingSelection.box.x, 0.55) * 100}%`,
                      bottom: `${(1 - pendingSelection.box.y) * 100}%`,
                    }
                  : {
                      left: `${Math.min(pendingSelection.box.x, 0.55) * 100}%`,
                      top: `${(pendingSelection.box.y + pendingSelection.box.h) * 100}%`,
                    },
              onPointerDown: (event) => event.stopPropagation(),
              onPointerUp: (event) => event.stopPropagation(),
              onClick: annotatePendingSelection,
            },
            t('annotateSelection'),
          )

    /** The editor for an existing annotation, anchored to its mark. */
    const editPopover =
      editing === null
        ? null
        : h(
            'div',
            {
              className: 'dsh-scholia-compose-pop',
              style: editorStyle(editing.page ? editing.rect : undefined),
              onPointerDown: moveEditor,
              onPointerMove: (event) => event.stopPropagation(),
              onPointerUp: (event) => event.stopPropagation(),
            },
            h('div', { className: 'dsh-scholia-muted dsh-scholia-compose-title' }, t('editTitle')),
            editing.quote
              ? h(
                  'div',
                  { className: 'dsh-scholia-compose-quote', style: { borderLeftColor: editing.color } },
                  editing.quote,
                )
              : null,
            h('textarea', {
              autoFocus: true,
              'aria-label': t('commentLabel'),
              value: editing.text,
              onChange: (event) => setEditing({ ...editing, text: event.target.value }),
              onKeyDown: (event) => {
                if (event.key === 'Escape') setEditing(null)
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) saveEdit()
              },
            }),
            h(
              'div',
              { className: 'dsh-scholia-compose-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-link dsh-scholia-link-danger',
                  onClick: async () => {
                    await act('delete', editing.id)
                    if (mounted.current) setEditing(null)
                  },
                },
                t('delete'),
              ),
              h(
                'button',
                { type: 'button', className: 'dsh-scholia-btn', onClick: () => setEditing(null) },
                t('cancel'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-btn dsh-scholia-btn-primary',
                  disabled: editing.text.trim().length === 0,
                  onClick: saveEdit,
                  title: `${t('save')} (${SUBMIT_MOD}+Enter)`,
                },
                t('save'),
              ),
            ),
          )

    /** The comment box, anchored to the mark it belongs to. */
    const composePopover =
      draft === null || draft.live
        ? null
        : h(
            'div',
            {
              className: 'dsh-scholia-compose-pop',
              style: editorStyle(pageSizes[draft.page - 1] ? draft : undefined),
              onPointerDown: moveEditor,
              onPointerMove: (event) => event.stopPropagation(),
              onPointerUp: (event) => event.stopPropagation(),
            },
            h('div', { className: 'dsh-scholia-muted dsh-scholia-compose-title' }, t('addHere')),
            draft.quote ? h('div', { className: 'dsh-scholia-compose-quote' }, draft.quote) : null,
            h('textarea', {
              autoFocus: true,
              'aria-label': t('commentLabel'),
              value: draftText,
              placeholder: t('commentPlaceholder'),
              onChange: (event) => setDraftText(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Escape') {
                  setDraft(null)
                  setDraftText('')
                }
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submitDraft()
              },
            }),
            h(
              'div',
              { className: 'dsh-scholia-compose-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-btn',
                  onClick: () => {
                    setDraft(null)
                    setDraftText('')
                  },
                },
                t('cancel'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-scholia-btn dsh-scholia-btn-primary',
                  disabled: draftText.trim().length === 0,
                  onClick: submitDraft,
                  title: `${t('save')} (${SUBMIT_MOD}+Enter)`,
                },
                t('save'),
              ),
            ),
          )

    const pagePane = h(
      'div',
      {
        className: 'dsh-scholia-scroll',
        ref: attachScroll,
        style: { '--scholia-zoom': zoom } as React.CSSProperties,
        // Coalesced to one measurement per frame: a wheel gesture fires dozens
        // of scroll events, and the counter only needs the last one.
        onScroll: () => {
          if (resizingWidth.current || !pageOffsets.current.length) return
          const settle = () => {
            scrollFrame.current = 0
            if (!resizingWidth.current) trackVisiblePage()
          }
          if (typeof globalThis.requestAnimationFrame !== 'function') {
            settle()
            return
          }
          if (scrollFrame.current !== 0) return
          scrollFrame.current = globalThis.requestAnimationFrame(settle)
        },
      },

      pageSizes.length === 0
        ? h('div', { className: 'dsh-scholia-empty' }, error ? t('failed') : t('building'))
        : pageSizes.map((size, index) => {
            const page = index + 1
            return h(
              'div',
              {
                key: page,
                className: 'dsh-scholia-page',
                'data-inverted': tone === 'dark' || (tone === 'auto' && autoDark) ? 'true' : 'false',
                style: {
                  aspectRatio: `${size.width} / ${size.height}`,
                  '--scholia-intrinsic-width': size.width,
                  cursor: mode === 'box' || mode === 'point' ? 'crosshair' : undefined,
                } as React.CSSProperties,
                onPointerDown: (event) => onPointerDown(event, page),
                onPointerMove: (event) => onPointerMove(event, page),
                onPointerLeave: () => setHover(null),
                onContextMenu: (event) => {
                  if (mode === 'text' && draft === null) return
                  event.preventDefault()
                  event.stopPropagation()
                  cancelTool()
                },
                onPointerUp,
                onPointerCancel: onPointerUp,
                onMouseUp: () => {
                  if (mode === 'text') captureSelection(page)
                },
              },
              h('div', {
                className: 'dsh-scholia-bitmap',
                ref: (node) => {
                  if (node === null) return
                  const existing = pagesRef.current.get(page) ?? {}
                  pagesRef.current.set(page, { ...existing, bitmap: node, wrap: node.parentElement })
                },
              }),
              h('div', {
                className: 'dsh-scholia-text',
                'data-mode': mode,
                ref: (node) => {
                  if (node === null) return
                  const existing = pagesRef.current.get(page) ?? {}
                  pagesRef.current.set(page, { ...existing, text: node })
                },
              }),
              h(
                'div',
                { className: 'dsh-scholia-marks' },
                annotations.map((entry, order) => {
                  const anchored = anchors.get(entry.id)
                  if (entry.revision !== openedVersion && !anchored) return null
                  if ((anchored?.page ?? entry.page) !== page) return null
                  const rects =
                    anchored?.rects ??
                    (Array.isArray(entry.rects) && entry.rects.length > 0 ? entry.rects : [entry])
                  return rects.map((rect, rectIndex) =>
                    h(
                      'div',
                      {
                        key: `${entry.id}-${rectIndex}`,
                        className: 'dsh-scholia-box',
                        'data-active': activeId === entry.id ? 'true' : 'false',
                        'data-annotation-id': entry.id,
                        style: {
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                          borderColor: markColor(entry).line,
                          background: markColor(entry).fill,
                          ...(activeId === entry.id
                            ? { boxShadow: `0 0 0 1px ${markColor(entry).line}` }
                            : {}),
                        },
                        onPointerDown: (event) => {
                          event.stopPropagation()
                          setActiveId(entry.id)
                          revealRow(entry.id)
                        },
                        onClick: (event) => {
                          event.stopPropagation()
                          setDraft(null)
                          setEditing({
                            id: entry.id,
                            page,
                            rect: rects[0] ?? rect,
                            quote: entry.quote ?? '',
                            text: entry.comment,
                            color: markColor(entry).line,
                          })
                        },
                      },
                      rectIndex === 0
                        ? h('b', { style: { background: markColor(entry).line } }, String(order + 1))
                        : null,
                    ),
                  )
                }),
                pendingSelection !== null && pendingSelection.page === page ? selectionAction : null,
                editing !== null && editing.page === page ? editPopover : null,
                draft !== null && draft.page === page && !draft.live ? composePopover : null,
                // While the comment is being written, show exactly what will be
                // annotated: otherwise the region is only visible after saving.
                draft !== null &&
                  draft.page === page &&
                  !draft.live &&
                  (capture.current?.draft !== draft || capture.current.revision === openedVersion)
                  ? draft.rects.map((rect, rectIndex) =>
                      h('div', {
                        key: `draft-${rectIndex}`,
                        className: 'dsh-scholia-draftbox',
                        style: {
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                        },
                      }),
                    )
                  : null,
                paint !== null && paint.page === page
                  ? paint.rects.map((rect, rectIndex) =>
                      h('div', {
                        key: `paint-${rectIndex}`,
                        className: 'dsh-scholia-paintbox',
                        style: {
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                        },
                      }),
                    )
                  : null,
                hover !== null && hover.page === page && mode === 'point'
                  ? hover.rects.map((rect, rectIndex) =>
                      h('div', {
                        key: `hover-${rectIndex}`,
                        className: 'dsh-scholia-hoverbox',
                        'data-snapped': hover.snapped ? 'true' : 'false',
                        style: {
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                        },
                      }),
                    )
                  : null,
                draft !== null && draft.page === page && draft.live
                  ? h('div', {
                      className: 'dsh-scholia-marquee',
                      style: {
                        left: `${draft.x * 100}%`,
                        top: `${draft.y * 100}%`,
                        width: `${draft.w * 100}%`,
                        height: `${draft.h * 100}%`,
                      },
                    })
                  : null,
                draft !== null && draft.page === page && draft.live
                  ? (draft.rects ?? []).map((rect, rectIndex) =>
                      h('div', {
                        key: `snap-${rectIndex}`,
                        className: 'dsh-scholia-snapbox',
                        style: {
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                        },
                      }),
                    )
                  : null,
              ),
            )
          }),
    )

    /**
     * Which entry describes the page on screen.
     *
     * A previewer marks the section the reader is in, not every entry that
     * happens to land on this page, so the last entry starting at or before it
     * wins.
     */
    let currentOutline = -1
    outline.forEach((entry, index) => {
      if (entry.page !== undefined && entry.page <= visiblePage) currentOutline = index
    })

    /** The document's own contents, opened from the right edge. */
    const outlinePane = h(
      'div',
      { className: 'dsh-scholia-outline', title: t('outlineShow') },
      outline.length === 0
        ? h('div', { className: 'dsh-scholia-outline-empty' }, t('outlineEmpty'))
        : outline.map((entry, index) =>
            h(
              'button',
              {
                key: `${index}-${entry.title}`,
                type: 'button',
                className: 'dsh-scholia-outline-row',
                'data-level': String(Math.min(entry.depth, 3)),
                'data-current': index === currentOutline ? 'true' : 'false',
                'aria-current': index === currentOutline ? 'location' : undefined,
                disabled: entry.page === undefined,
                onClick: () => {
                  if (entry.page === undefined) return
                  goToPage(entry.page)
                },
              },
              h('span', { className: 'dsh-scholia-outline-title' }, entry.title),
              h(
                'span',
                { className: 'dsh-scholia-outline-page' },
                entry.page === undefined ? '' : (printedLabel(entry.page) ?? String(entry.page)),
              ),
            ),
          ),
    )

    /** The find bar: an overlay, so opening it never reflows the toolbar. */
    const findBar = !searchOpen
      ? null
      : h(
          'div',
          { className: 'dsh-scholia-findbar', 'data-outline': outlineOpen },
          h('input', {
            className: 'dsh-scholia-findbar-input',
            type: 'search',
            value: searchText,
            placeholder: t('searchPlaceholder'),
            'aria-label': t('searchPlaceholder'),
            autoFocus: true,
            onChange: (event) => {
              setSearchText(event.target.value)
              findByPage.current?.search(event.target.value)
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                findByPage.current?.search(searchText, { again: true, previous: event.shiftKey })
              }
              if (event.key === 'Escape') closeSearch()
            },
          }),
          h(
            'span',
            { className: 'dsh-scholia-muted' },
            !searchText ||
              searchCount === null ||
              (searchCount.total === 0 && searchCount.state !== FIND_NOT_FOUND)
              ? ''
              : searchCount.total === 0
                ? t('searchNone')
                : `${searchCount.current} / ${searchCount.total}`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn',
              title: t('searchPrevious'),
              'aria-label': t('searchPrevious'),
              disabled: !searchText || !searchCount?.total,
              onClick: () => findByPage.current?.search(searchText, { again: true, previous: true }),
            },
            icon('up'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn',
              title: t('searchNext'),
              'aria-label': t('searchNext'),
              disabled: !searchText || !searchCount?.total,
              onClick: () => findByPage.current?.search(searchText, { again: true }),
            },
            icon('down'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-disclosure',
              title: t('searchClose'),
              'aria-label': t('searchClose'),
              onClick: closeSearch,
            },
            icon('close'),
          ),
        )

    const sendLabel = sending ? 'sending' : reviewBusy ? 'reviewBusy' : 'send'
    const requestAvailable = usesField(template.message, 'request')
    /** The annotation panel belongs to the preview: it names page positions. */
    const annotationPanel = h(
      'div',
      {
        className: 'dsh-scholia-drawer',
        ref: panelRef,
        style: { height: listOpen ? `${panelHeight}px` : undefined },
      },
      listOpen
        ? h('div', {
            className: 'dsh-scholia-grip',
            title: t('resizePanel'),
            onPointerDown: startResize,
          })
        : null,
      h(
        'div',
        { className: 'dsh-scholia-drawer-head' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-scholia-disclosure dsh-scholia-list-toggle',
            title: listOpen ? t('hideList') : t('showList'),
            'aria-expanded': listOpen,
            onClick: () => setListOpen((open) => !open),
          },
          icon('right'),
          t('annotations'),
        ),
        h(
          'span',
          {
            className: 'dsh-scholia-seg dsh-scholia-seg-group',
            role: 'group',
            'aria-label': t('markToolsHint'),
          },
          (
            [
              ['text', t('textTool'), icon('text'), t('hintText')],
              ['box', t('boxTool'), icon('region'), t('hintBox')],
              ['point', t('pointTool'), icon('point'), t('hintPoint')],
            ] as const
          ).map(([option, label, glyph, hint]) =>
            h(
              'button',
              {
                key: option,
                type: 'button',
                className: 'dsh-scholia-seg-btn dsh-scholia-seg-tool',
                'data-active': mode === option ? 'true' : 'false',
                'aria-pressed': mode === option,
                'aria-label': label,
                title: hint,
                onClick: () => {
                  if (mode === 'text' && option === 'text') return
                  setMode(mode === option ? 'text' : option)
                  setDraft(null)
                  setPendingSelection(null)
                },
              },
              glyph,
              label,
            ),
          ),
        ),
        h(
          'span',
          { className: 'dsh-scholia-drawer-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-link',
              'aria-label': t('exportReview'),
              disabled: annotations.length === 0 || !opened || busy || sending,
              onClick: exportReview,
              title: t('exportHint'),
            },
            t('exportReview'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-link dsh-scholia-link-danger',
              'aria-label': t('clearAll'),
              disabled: openCount === 0,
              onClick: () => setConfirmClear(true),
              title: t('clearAll'),
            },
            t('clearAll'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-scholia-btn dsh-scholia-btn-primary dsh-scholia-send',
              disabled: sending || sendBlock !== undefined,
              'aria-label': t(sendLabel),
              onClick: sendToAgent,
              title: sendBlock ?? `${t('sendHint')} (${SUBMIT_MOD}+Enter)`,
            },
            h(
              'span',
              { className: 'dsh-scholia-send-label' },
              (['send', 'sending', 'reviewBusy'] as const).map((label) =>
                h('span', { key: label, 'aria-hidden': label !== sendLabel }, t(label)),
              ),
            ),
          ),
        ),
        confirmClear
          ? h(
              'div',
              { className: 'dsh-scholia-clear-confirm' },
              h('span', null, format(t('clearConfirm'), { count: openCount })),
              h(
                'span',
                { className: 'dsh-scholia-drawer-actions' },
                h(
                  'button',
                  { type: 'button', className: 'dsh-scholia-btn', onClick: () => setConfirmClear(false) },
                  t('cancel'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'dsh-scholia-btn dsh-scholia-btn-danger', onClick: clearAll },
                  t('clearAll'),
                ),
              ),
            )
          : null,
      ),
      listOpen
        ? h(
            'div',
            { className: 'dsh-scholia-review-options' },
            h(
              'select',
              {
                'aria-label': t('reviewPreset'),
                title: t('reviewPreset'),
                value: preset,
                disabled: sending,
                onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                  setPreset(event.target.value as ReviewPreset | ''),
              },
              h(
                'option',
                { value: '' },
                `${t('profilePreset')} · ${t(profile?.reviewTemplate || profile?.annotationTemplate ? 'customPreset' : `preset_${profile?.reviewPreset ?? 'source'}`)}`,
              ),
              (Object.keys(presets) as ReviewPreset[])
                .filter(
                  (key) =>
                    profile?.reviewTemplate ||
                    profile?.annotationTemplate ||
                    key !== (profile?.reviewPreset ?? 'source'),
                )
                .map((key) => h('option', { key, value: key }, t(`preset_${key}`))),
            ),
            h('input', {
              type: 'text',
              'aria-label': t('batchRequest'),
              placeholder: t('batchRequest'),
              value: batchRequest,
              'data-available': requestAvailable,
              disabled: sending || !requestAvailable,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setBatchRequest(event.target.value),
            }),
            h(
              'small',
              { className: 'dsh-scholia-review-meta dsh-scholia-muted' },
              h(
                'span',
                { 'data-available': openCount > 0 },
                needsSource && sourceMap
                  ? sourceMap === 'synctex'
                    ? 'SyncTeX'
                    : 'tinymist'
                  : t('pageLocation'),
                onDemandImages ? ` · ${t('imagesOnDemand')}` : '',
              ),
              h(
                'span',
                { className: 'dsh-scholia-review-total' },
                format(t('annotationTotal'), { count: annotations.length }),
              ),
              h(
                'span',
                { className: 'dsh-scholia-review-files' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-scholia-link',
                    disabled: sending || !opened || busy,
                    title: t('importHint'),
                    onClick: () => importRef.current?.click(),
                  },
                  t('importReview'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-scholia-link',
                    disabled: annotations.length === 0 || !opened || busy || sending,
                    title: t('exportFileHint'),
                    onClick: downloadReview,
                  },
                  t('exportFile'),
                ),
              ),
            ),
            // Offscreen: Import opens it, and the browser owns the file picker.
            h('input', {
              ref: importRef,
              type: 'file',
              accept: '.md,.markdown',
              hidden: true,
              tabIndex: -1,
              'aria-label': t('importReview'),
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                void importReview(event.currentTarget.files?.[0])
                // Clearing lets the same file be chosen again.
                event.currentTarget.value = ''
              },
            }),
            built?.pdfDigest
              ? React.createElement(PdfSourceControl, { source: pdfSource, disabled: sending, t })
              : null,
          )
        : null,
      !listOpen
        ? null
        : annotations.length === 0
          ? h(
              'div',
              { className: 'dsh-scholia-panel-empty' },
              h(
                'span',
                { className: 'dsh-scholia-muted' },
                mode === 'box' ? t('hintBox') : mode === 'point' ? t('hintPoint') : t('hintText'),
              ),
            )
          : h(
              'div',
              { className: 'dsh-scholia-list' },
              annotations.slice(0, listLimit).map((entry, index) => {
                const placement = entry.revision === openedVersion ? entry : anchors.get(entry.id)
                return h(
                  'div',
                  {
                    key: entry.id,
                    ref: (node) => {
                      if (node === null) rowRefs.current.delete(entry.id)
                      else rowRefs.current.set(entry.id, node)
                    },
                    className: 'dsh-scholia-row',
                    'data-active': activeId === entry.id ? 'true' : 'false',
                    style: { borderLeftColor: markColor(entry).line },
                    onClick: () => {
                      setActiveId(entry.id)
                      setDraft(null)
                      setEditing({
                        id: entry.id,
                        page: placement?.page ?? 0,
                        rect: placement?.rects?.[0] ?? entry,
                        quote: entry.quote ?? '',
                        text: entry.comment,
                        color: markColor(entry).line,
                      })
                      const target = scrollRef.current?.querySelector(`[data-annotation-id="${entry.id}"]`)
                      target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                    },
                  },
                  h(
                    'div',
                    { className: 'dsh-scholia-row-head' },
                    h(
                      'span',
                      null,
                      `#${index + 1}${placement ? ` · ${format(t('annotationPage'), { page: placement.page })}` : ''}`,
                    ),
                    !placement
                      ? h(
                          'span',
                          {
                            className: placement === null ? 'dsh-scholia-location-lost' : 'dsh-scholia-muted',
                          },
                          t(placement === null ? 'staleMark' : 'relocatingMarks'),
                        )
                      : null,
                    h(
                      'span',
                      { className: 'dsh-scholia-row-actions' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-scholia-link dsh-scholia-link-danger',
                          onClick: (event) => {
                            event.stopPropagation()
                            act('delete', entry.id)
                          },
                        },
                        t('delete'),
                      ),
                    ),
                  ),
                  entry.quote
                    ? h(
                        'div',
                        { className: 'dsh-scholia-quote', style: { borderLeftColor: markColor(entry).line } },
                        entry.quote,
                      )
                    : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-scholia-row-text',
                      title: t('editTitle'),
                      'aria-label': `${t('editTitle')} ${index + 1} · ${entry.comment}`,
                    },
                    entry.comment,
                  ),
                )
              }),
              annotations.length > listLimit
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-scholia-listmore',
                      onClick: () => setListLimit((previous) => previous + LIST_PAGE),
                    },
                    format(t('showMore'), { count: annotations.length - listLimit }),
                  )
                : null,
            ),
    )

    return h(
      'div',
      {
        className: 'dsh-scholia-root',
        ref: rootRef,
        onPointerDown: () => {
          if (pendingSelection !== null) setPendingSelection(null)
          // Keys are listened for on this element, so a click anywhere in the
          // panel has to move focus here — otherwise ⌘↩ only works after using
          // a form control.
          rootRef.current?.focus?.({ preventScroll: true })
        },
        onKeyDown: (event) => {
          // The composer owns its own ⌘↩; anywhere else it sends the batch.
          const typing =
            event.target instanceof globalThis.HTMLElement &&
            ['TEXTAREA', 'INPUT', 'SELECT'].includes(event.target.tagName)
          if (typing || (event.key === ' ' && event.target instanceof HTMLButtonElement)) return
          if (event.key === 'Escape') {
            if (confirmClear) {
              setConfirmClear(false)
              return
            }
            cancelTool()
            setEditing(null)
            return
          }
          if (event.altKey === false && event.metaKey === false) {
            const page = event.key === 'PageDown' || (event.key === ' ' && !event.shiftKey)
            const back = event.key === 'PageUp' || (event.key === ' ' && event.shiftKey)
            if (event.ctrlKey && (event.key === 'PageDown' || event.key === 'PageUp')) {
              // Acrobat's page step: a whole page rather than a screen.
              event.preventDefault()
              goToPage(visiblePage + (event.key === 'PageDown' ? 1 : -1))
              return
            }
            if (page || back) {
              event.preventDefault()
              scrollByScreen(page ? 1 : -1)
              return
            }
            if (event.key === 'Home' || event.key === 'End') {
              event.preventDefault()
              scrollToEnd(event.key === 'End' ? 'end' : 'start')
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              scrollRef.current?.scrollBy?.({ top: event.key === 'ArrowDown' ? 60 : -60 })
              return
            }
          }
          if ((event.metaKey || event.ctrlKey) && (event.key === 'f' || event.key === 'F')) {
            event.preventDefault()
            setSearchOpen(true)
            return
          }
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
          if (sendLock.current || openCount === 0 || sending) return
          event.preventDefault()
          sendToAgent()
        },
        tabIndex: -1,
      },
      h('style', null, css),
      toolbar,
      h(
        'div',
        { className: 'dsh-scholia-body' },
        pagePane,
        outlineOpen ? outlinePane : null,
        findBar,
        refreshButton,
        editing?.page === 0 ? editPopover : null,
        draft && !pageSizes[draft.page - 1] ? composePopover : null,
      ),
      waitingBar && h('div', { className: 'dsh-scholia-wait-anchor' }, waitingBar),
      annotationPanel,
      toasts,
    )
  }
}
