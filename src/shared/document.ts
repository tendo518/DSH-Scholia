export interface Rect {
  x: number
  y: number
  w: number
  h: number
}
export type ReviewPreset = 'source' | 'visual' | 'concise'
export type ImagePolicy = 'off' | 'prefer' | 'required'
export interface ReviewConfig {
  reviewImagePolicy?: ImagePolicy
  reviewOnDemandImages?: boolean
  reviewPreset?: ReviewPreset
  reviewTemplate?: string
  annotationTemplate?: string
}
export type SelectionKind = 'text' | 'area' | 'point'
export interface PageSize {
  /** PDF.js viewport transform at scale 1, including crop, user units and rotation. */
  transform?: number[]
  width: number
  height: number
}
export interface Placement {
  page: number
  rects: Rect[]
}
export interface Annotation extends Rect, Placement {
  id: string
  quote: string
  comment: string
  color: number
  kind?: SelectionKind
  originalSize?: PageSize
  selectionRect?: Rect
  snapshotKey?: string
  revision?: string
  status: 'open' | 'resolved'
  createdAt: string
  updatedAt: string
}
export type ReviewAnchor = Pick<
  Annotation,
  'id' | 'page' | 'quote' | 'revision' | 'rects' | 'selectionRect' | keyof Rect
>
export interface Diagnostic {
  severity: string
  message: string
  code?: string
  file?: string
  line?: number
  column?: number
}
export type SourceMapKind = 'tinymist' | 'synctex'

export interface BuildInfo {
  pdfPath: string
  pdfRelative?: string
  version: string
  bytes: number
  pageCount: number
  compiler: string
  diagnostics: Diagnostic[]
}
export interface PdfSourceLink {
  id: string
  kind: SourceMapKind
  source: string
}
export interface PreviewBuild extends BuildInfo {
  sourceMap?: SourceMapKind
  file: string
  reviewConfig?: ReviewConfig
  retainedPdfPath?: string
  pdfBase64: string
  pdfDigest?: string
}
export interface SourceMatch {
  quality?: 'mapped' | 'nearby' | 'miss' | 'unavailable'
  line: number | null
  column: number | null
  file: string | null
  snippet: string | null
}
export const routes = {
  build: '/dsh-scholia/build',
  changes: '/dsh-scholia/changes',
  annotations: '/dsh-scholia/annotations',
  resolve: '/dsh-scholia/resolve',
  sourceLink: '/dsh-scholia/source-link',
  status: '/dsh-scholia/status',
  vendor: '/dsh-scholia/vendor',
  rpcBuild: '/api/typst.build',
} as const
