import type { BuildInfo, Diagnostic, ReviewConfig } from '../shared/document.js'
import type { SourceLocator } from './source-locator.js'
import type { DocumentError } from '../lib/errors.js'

export interface Target {
  absolute: string
  workspace: string
}
export type ResolveTarget = (sessionId: unknown, file: unknown) => Promise<Target>
export type QueryPoint = [page: number, point: [x: number, y: number]]
export interface SourceHit {
  line: number
  column: number | null
  nearby?: boolean
  filepath?: string
}
export interface SourceStamp {
  path: string
  version: string
}
export interface ProducedPdf extends BuildInfo {
  locator?: SourceLocator
}
export interface CachedBuild extends ProducedPdf {
  inputVersion: string
}
export interface CompiledBuild extends CachedBuild {
  absolute: string
  sources: SourceStamp[]
}
export interface RenderOutput {
  page: number
  path: string
  bytes?: number
}
export interface RenderResult {
  outputs: RenderOutput[]
  pageCount: number
  diagnostics: Diagnostic[]
  compiler: string
  notice?: string
}
export interface Config extends ReviewConfig {
  typstPath?: string
  tinymistPath?: string
  latexmkPath?: string
  ppi?: number
}
export interface ProviderOptions {
  config?: Config
  maxPpi?: number
  errorClass: typeof DocumentError
  resolveExecutable: (name: string) => Promise<string>
}
export interface DocumentProvider {
  id?: string
  compiler?: string
  extensions: string[]
  build(request: Target & { fresh?: boolean }): Promise<ProducedPdf>
  probe(request: Target): Promise<ProducedPdf | undefined>
  render(
    request: Target & { format: 'png' | 'pdf' | 'svg'; pages?: string; ppi: number },
  ): Promise<RenderResult>
  dispose(): void
}
