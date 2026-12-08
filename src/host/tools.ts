import { basename } from 'node:path'
import { stat } from 'node:fs/promises'
import { MAX_RENDER_PAGES, selectPages } from '../lib/pages.js'
import { DocumentError } from '../lib/errors.js'
import { MAX_PPI, type Documents } from './documents.js'
import type { HostContext, Body } from './context.js'
import { isInteger } from './context.js'
import type { Annotation, Diagnostic, ReviewAnchor } from '../shared/document.js'
import type { RenderResult } from '../providers/types.js'
import type { ReviewMode } from './review-render.js'

type ReviewRow = { file: string; annotation: Annotation }
type ToolRender = RenderResult & {
  file: string
  omittedPages: number
  mode?: ReviewMode
  revision?: 'original' | 'current'
  version?: string
}
type ToolAnnotations = { annotations: ReviewRow[]; deletedIds?: string[]; missingIds?: string[] }

function describeDiagnostic(entry: Diagnostic) {
  const location = [entry.file, entry.line, entry.column].filter((value) => value !== undefined).join(':')
  return `${entry.severity}: ${entry.message}${location ? ` (${location})` : ''}`
}

function diagnosticText(diagnostics: Diagnostic[], full: boolean) {
  if (diagnostics.length === 0) return ''
  if (full) return `Diagnostics:\n${diagnostics.map((entry) => `- ${describeDiagnostic(entry)}`).join('\n')}`
  const warnings = diagnostics.filter((entry) => entry.severity === 'warning' || entry.severity === 'error')
  if (warnings.length === 0) return ''
  const affected = warnings.find(
    (entry) =>
      entry.severity === 'error' ||
      /unknown font|font .*substitut|overflow|missing (?:character|glyph)|undefined (?:references?|citations?)/i.test(
        entry.message,
      ),
  )
  return `Compiler diagnostics (${warnings.length}).${affected ? ` ${describeDiagnostic(affected)}` : ''}`
}

export function registerTools(
  ctx: HostContext,
  documents: Documents,
  annotationAction: (
    body: Body,
  ) => Promise<{ file: string; annotations: Annotation[]; deletedIds?: string[] }>,
  lookupAnnotation: (absolute: string, id: string) => Promise<ReviewAnchor | undefined>,
) {
  const { resolveTarget, providerFor, reviewOnDemandImages } = documents
  ctx.effect(
    () =>
      ctx.tools.register<ToolRender>({
        name: 'doc_render',
        description:
          'Render Typst, LaTeX, or an existing PDF. Returns output paths and page count. Use it to verify compilation or obtain page images for inspection.',
        // A full JSON Schema, not a map of names to properties: the Host hands
        // `parameters` to the model unchanged, and a provider rejects anything that
        // is not a schema ("... is not of type \"string\"").
        parameters: {
          type: 'object',
          properties: {
            file: {
              type: 'string',
              description:
                'Path to the document, absolute or relative to the session working directory: a .typ or .tex file, or a .pdf.',
            },
            format: {
              type: 'string',
              enum: ['png', 'pdf', 'svg'],
              description: 'Defaults to png. PDF contains the whole document. SVG pages require Typst.',
            },
            pages: {
              type: 'string',
              description: `PNG/SVG pages, e.g. "1-3,5". Up to ${MAX_RENDER_PAGES} pages per call. Defaults to the first ${MAX_RENDER_PAGES}.`,
            },
            mode: {
              type: 'string',
              enum: ['precise', 'full_page'],
              description:
                'Optional PNG inspection. Precise crops an annotation or a unique quote on one page. Full_page returns whole pages.',
            },
            annotationId: {
              type: 'string',
              description: 'Show the page from annotation time. Without an ID, render the current document.',
            },
            quote: {
              type: 'string',
              description:
                'Text to locate in precise mode. Provide one page when inspecting a quote without an annotation ID.',
            },
            showDiagnostics: {
              type: 'boolean',
              description:
                'Show compiler diagnostic details after a successful render. Defaults to a brief warning summary.',
            },
            ppi: {
              type: 'integer',
              description: 'Raster density for png output, 40-400. Defaults to 144.',
            },
          },
          required: ['file'],
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (args, value) => [
            {
              type: 'text',
              text: [
                `Rendered ${value.file} (${value.pageCount} ${value.pageCount === 1 ? 'page' : 'pages'}).`,
                value.outputs
                  .map((row) => (row.page === 0 ? `- PDF: ${row.path}` : `- page ${row.page}: ${row.path}`))
                  .join('\n'),
                value.version
                  ? `PDF version ${value.version} (${value.revision}). Use read_image on a returned PNG if needed.`
                  : '',
                value.notice,
                value.omittedPages
                  ? `${value.omittedPages} more requested pages were omitted. Request another page range to render them.`
                  : '',
                diagnosticText(value.diagnostics, args.showDiagnostics === true),
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ],
        },
        isConcurrencySafe: () => true,
        async execute(raw, exec) {
          const sessionId = exec.agent?.session?.id
          const { absolute, workspace } = await resolveTarget(
            sessionId,
            typeof raw.file === 'string' ? raw.file : '',
          )
          if (raw.revision !== undefined) {
            throw new DocumentError(
              'doc_render/invalid-argument',
              'Remove revision. Supply an annotation ID for the original PDF, or omit it to render the current document.',
            )
          }
          const format = raw.format ?? 'png'
          if (format !== 'png' && format !== 'pdf' && format !== 'svg') {
            throw new DocumentError('doc_render/invalid-format', 'Choose png, pdf, or svg.')
          }
          const pages = typeof raw.pages === 'string' ? raw.pages.trim() || undefined : undefined
          if (
            format !== 'pdf' &&
            pages &&
            !/^\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*$/.test(pages)
          ) {
            throw new DocumentError('doc_render/invalid-pages', 'Use page numbers or ranges such as "1-3,5".')
          }
          const ppi = isInteger(raw.ppi) ? Math.min(MAX_PPI, Math.max(40, raw.ppi)) : 144
          if (raw.mode !== undefined) {
            const { mode, annotationId } = raw
            if ((mode !== 'precise' && mode !== 'full_page') || format !== 'png') {
              throw new DocumentError(
                'doc_render/invalid-mode',
                'Choose precise or full_page with PNG output.',
              )
            }
            if (annotationId !== undefined && !reviewOnDemandImages) {
              throw new DocumentError(
                'doc_render/image-lookup-disabled',
                'On-demand images for review annotations are disabled.',
              )
            }
            const annotation =
              typeof annotationId === 'string' ? await lookupAnnotation(absolute, annotationId) : undefined
            if (annotationId !== undefined && !annotation) {
              throw new DocumentError(
                'doc_render/annotation-not-found',
                'No matching annotation was found for this document.',
              )
            }
            const quote = typeof raw.quote === 'string' ? raw.quote.trim() : undefined
            if (mode === 'precise' && !annotation && (!pages || !quote)) {
              throw new DocumentError(
                'doc_render/anchor-required',
                'Supply an annotation ID, or use one page and a quote for precise mode on the current PDF.',
              )
            }
            if (annotation && (quote || (pages && pages !== String(annotation.page)))) {
              throw new DocumentError(
                'doc_render/invalid-anchor',
                `The annotation identifies page ${annotation.page} of the original PDF. Omit pages and quote, or omit annotationId to inspect the current document.`,
              )
            }
            const { renderReview } = await import('./review-render.js')
            const result = await renderReview(documents, {
              absolute,
              workspace,
              mode,
              pages,
              ppi,
              annotation,
              quote,
              signal: exec.signal,
            })
            return { file: absolute, ...result }
          }
          if (raw.quote !== undefined || raw.annotationId !== undefined) {
            throw new DocumentError(
              'doc_render/invalid-mode',
              'Specify mode precise or full_page when using a quote or annotation ID.',
            )
          }
          const provider = providerFor(absolute)
          if (provider === undefined) {
            throw new DocumentError('typst/unsupported-file', `No provider renders ${basename(absolute)}.`)
          }

          exec.signal?.throwIfAborted()
          let rendered: RenderResult
          try {
            rendered = await provider.render({ absolute, workspace, format, pages, ppi })
          } catch (error) {
            if (
              format !== 'png' ||
              !(error instanceof DocumentError) ||
              !/\/render-(?:missing|failed)$/.test(error.code)
            )
              throw error
            exec.signal?.throwIfAborted()
            const pdf = await provider.render({ absolute, workspace, format: 'pdf', ppi })
            rendered = {
              ...pdf,
              notice: `PNG rendering failed. Returned the full PDF. ${error.message.split('\n')[0].slice(0, 300)}`,
            }
          }
          exec.signal?.throwIfAborted()
          const files = await Promise.all(
            rendered.outputs.map(async (row) => {
              const info = await stat(row.path).catch(() => undefined)
              return info?.isFile() && info.size > 0 ? { page: row.page, path: row.path } : null
            }),
          )
          const outputs = files.filter((row) => row !== null)
          if (outputs.length === 0)
            throw new DocumentError('doc_render/no-output', 'Rendering produced no readable output.')
          const wholeDocument = outputs.some((row) => row.page === 0)
          const omittedPages = wholeDocument
            ? 0
            : selectPages(pages, rendered.pageCount).length - outputs.length
          return {
            file: absolute,
            pageCount: rendered.pageCount,
            compiler: rendered.compiler,
            diagnostics: rendered.diagnostics.map(({ severity, message, code, file, line, column }) => ({
              severity,
              message,
              ...(code !== undefined ? { code } : {}),
              ...(file !== undefined ? { file } : {}),
              ...(Number.isFinite(line) ? { line } : {}),
              ...(Number.isFinite(column) ? { column } : {}),
            })),
            outputs,
            omittedPages,
            ...(rendered.notice ? { notice: rendered.notice } : {}),
          }
        },
      }),
    'typst: render tool',
  )

  ctx.effect(
    () =>
      ctx.tools.register<ToolAnnotations>({
        name: 'doc_annotations',
        description:
          'Read the review annotations the user placed on a document preview, or delete them. Each annotation names the source file, a page, rectangles in page fractions, the quoted text when it came from a selection, and the comment. Call it with action "list" before editing a reviewed file. Annotations that were sent to the agent are already cleared from the panel.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'delete'],
              description: 'List the review annotations, or delete them.',
            },
            file: {
              type: 'string',
              description: 'Path to the document whose annotations are wanted.',
            },
            ids: {
              type: 'array',
              items: { type: 'string' },
              description: 'For delete, provide one or more exact IDs returned by list.',
            },
          },
          required: ['action', 'file'],
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [
            {
              type: 'text',
              text: [
                value.deletedIds ? `Deleted ${value.deletedIds.length} annotation(s).` : '',
                value.missingIds?.length ? `IDs not found: ${value.missingIds.join(', ')}.` : '',
                value.annotations.length
                  ? value.annotations
                      .map((row) => {
                        const one = row.annotation
                        const where = `page ${one.page} at (${one.x.toFixed(3)}, ${one.y.toFixed(3)}) ${one.w.toFixed(3)}x${one.h.toFixed(3)}`
                        return `- ${one.id} ${row.file} ${where}${one.quote ? ` quote "${one.quote.slice(0, 120)}"` : ''}: ${one.comment}`
                      })
                      .join('\n')
                  : 'No annotations.',
              ]
                .filter(Boolean)
                .join('\n'),
            },
          ],
        },
        isConcurrencySafe: () => true,
        async execute(raw, exec) {
          const { action, file } = raw
          if (action !== 'list' && action !== 'delete') {
            throw new DocumentError('typst/bad-action', 'Choose list or delete.')
          }
          if (typeof file !== 'string' || file.length === 0) {
            throw new DocumentError('typst/invalid-path', `Action "${action}" needs a file path.`)
          }
          let ids: string[] = []
          if (action === 'delete') {
            if (
              !Array.isArray(raw.ids) ||
              raw.ids.length === 0 ||
              !raw.ids.every((id) => typeof id === 'string' && id.trim().length > 0)
            ) {
              throw new DocumentError(
                'typst/annotation-ids-required',
                'Delete needs at least one annotation ID from list.',
              )
            }
            ids = [...new Set<string>(raw.ids)]
          }
          exec.signal?.throwIfAborted()
          const store = await annotationAction({ action, file, sessionId: exec.agent?.session?.id, ids })
          const result = {
            annotations: store.annotations.map((annotation) => ({ file: store.file, annotation })),
          }
          if (action === 'list') return result
          const deletedIds = store.deletedIds ?? []
          return { ...result, deletedIds, missingIds: ids.filter((id) => !deletedIds.includes(id)) }
        },
      }),
    'typst: annotations tool',
  )
}
