import type * as React from 'react'
import type { Rect, Placement, PageSize, SelectionKind } from '../shared/document.js'

export interface SessionActivity {
  running: boolean
  awaitingFirstTurn: boolean
  pendingSubmissions: readonly unknown[]
}

export interface PreviewProps {
  useSession?<T>(select: (snapshot: SessionActivity) => T): T
  sessionId: string
  resourceAddress: string
  scrollportRef?(element: HTMLElement | null): void
  content?:
    | { kind: 'text'; text: string; eof: boolean }
    | { kind: 'renderer'; revision?: number; loaded?(version: string): void; failed?(): void }
    | { kind: 'binary' }
}
export type PromptPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: 'image/jpeg'; data: string; name: string }
interface SessionSnapshot {
  key: string
  hooks?: {
    session?: {
      getSnapshot?(): SessionActivity
      prompt(
        messages: PromptPart[],
        mode: 'queue',
        signal: AbortSignal,
      ): Promise<{ ok: boolean; error?: { code: string; message: string; details?: { reason?: string } } }>
    }
  }
}
export interface ClientContext {
  effect(setup: () => unknown, label: string): unknown
  locale: {
    register(ns: string, dictionaries: Record<string, Record<string, string>>): unknown
    bind(ns: string): (key: string) => string
  }
  documentPreviews: {
    register(spec: {
      id: string
      extensions: string[]
      binaryExtensions?: string[]
      priority: 'extension'
      loading: 'renderer' | 'text-pages'
      title(): string
      wrap: boolean
    }): unknown
  }
  slots: {
    inject(name: string, register: () => unknown): unknown
    register(
      spec: { name: string; key: string; locale: string },
      component: React.ComponentType<PreviewProps>,
    ): unknown
  }
  uiSession?: { adapter?: { current?: { getSnapshot(): SessionSnapshot | undefined } } }
}
export interface Point {
  x: number
  y: number
}
export interface Draft extends Rect, Placement {
  selectionRect?: Rect
  originalSize?: PageSize
  kind: SelectionKind
  live: boolean
  quote?: string
}
export interface Picked extends Placement {
  quote: string
}
export interface Swipe {
  page: number
  from: Point
  last: Point
  moved: number
  element: HTMLElement
  picked: Set<number>
  boxes: Map<number, Rect>
}
export interface Edit {
  id: string
  page: number
  rect: Rect
  quote: string
  text: string
  color: string
}
export interface TextItem {
  str?: string
  transform?: number[]
  width?: number
}
export interface PageNodes {
  wrap?: HTMLElement | null
  canvas?: HTMLCanvasElement
  text?: HTMLElement
}
export interface OutlineItem {
  title: string
  page?: number
  depth: number
}
export interface Bookmark {
  title: string
  dest: unknown
  items?: Bookmark[]
}
export interface Viewport extends PageSize {
  scale: number
}
export interface PdfTask {
  cancel(): void
  promise: Promise<void>
}
export interface TextLayer {
  cancel(): void
  render(): Promise<void>
  textDivs: HTMLElement[]
}
export interface PdfDocument {
  numPages: number
  getPage(page: number): Promise<{
    getViewport(options: { scale: number }): Viewport
    getTextContent(): Promise<{ items: TextItem[] }>
    render(options: {
      canvasContext: CanvasRenderingContext2D
      viewport: Viewport
      transform?: number[]
    }): PdfTask
  }>
  getPageLabels(): Promise<string[] | null>
  getDestination(dest: string): Promise<unknown>
  getPageIndex(ref: object): Promise<number>
  getOutline(): Promise<Bookmark[] | null>
}
export interface PdfLoadingTask {
  promise: Promise<PdfDocument>
  destroy(): Promise<void>
}
export interface PdfModule {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(options: { data: Uint8Array; useSystemFonts: boolean }): PdfLoadingTask
  TextLayer: new (options: {
    textContentSource: { items: TextItem[] }
    container: HTMLElement
    viewport: Viewport
  }) => TextLayer
}
export interface MatchCounts {
  current: number
  total: number
}
export interface FindHandlers {
  onState?(state: number | null, counts?: MatchCounts): void
  onPage?(page: number): void
}
interface EventBus {
  on(event: string, callback: (payload: { state?: number; matchesCount?: MatchCounts }) => void): void
  dispatch(event: string, payload: object): void
}
export interface ViewerModule {
  EventBus: new () => EventBus
  PDFFindController: new (options: {
    linkService: { pagesCount: number; page: number }
    eventBus: EventBus
  }) => {
    setDocument(document: PdfDocument): void
    pageMatches: number[][]
    pageMatchesLength: number[][]
  }
}
export interface Failure {
  code?: string
  message: string
  details?: unknown
}
export function failureOf(error: unknown): Failure {
  if (error instanceof Error) {
    return {
      message: error.message,
      code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
      details: 'details' in error ? error.details : undefined,
    }
  }
  return { message: String(error) }
}
