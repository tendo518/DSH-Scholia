import { DocumentError } from '../lib/errors.js'
import type { Annotation } from '../shared/document.js'
import type { AnnotationStore } from './annotations.js'
import type { Body, HostContext } from './context.js'
import type { Documents } from './documents.js'
import type { AnnotationImage } from './review-render.js'

type ReviewRow = { file: string; annotation: Annotation }
type ToolAnnotations = { annotations: ReviewRow[]; deletedIds?: string[]; missingIds?: string[] }

export function registerTools(
  ctx: HostContext,
  documents: Documents,
  annotationAction: (
    body: Body,
  ) => Promise<{ file: string; annotations: Annotation[]; deletedIds?: string[] }>,
  lookupAnnotation: AnnotationStore['lookup'],
) {
  ctx.effect(
    () =>
      ctx.tools.register<AnnotationImage>({
        name: 'doc_annotation_image',
        description: 'Get an image of the PDF as it appeared when a review annotation was made.',
        parameters: {
          type: 'object',
          properties: {
            annotationId: {
              type: 'string',
              description: 'The annotation ID from the review message or doc_annotations.',
            },
            view: {
              type: 'string',
              enum: ['region', 'page'],
              description:
                'Defaults to region, which crops around the annotation. Use page for the whole page.',
            },
          },
          required: ['annotationId'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, { path, page }) => [
            {
              type: 'text',
              text: `Annotation-time PDF, page ${page}. Open the image with read_image: ${path}`,
            },
          ],
        },
        isConcurrencySafe: () => true,
        async execute(raw, exec) {
          const { annotationId, view = 'region' } = raw
          if (typeof annotationId !== 'string' || !annotationId) {
            throw new DocumentError('doc_annotation_image/id-required', 'Provide an annotation ID.')
          }
          if (view !== 'region' && view !== 'page') {
            throw new DocumentError('doc_annotation_image/invalid-view', 'Choose region or page.')
          }
          if (!documents.reviewOnDemandImages) {
            throw new DocumentError(
              'doc_annotation_image/disabled',
              'On-demand annotation images are disabled.',
            )
          }
          exec.signal?.throwIfAborted()
          const workspace = await documents.resourceWorkspaceOf(exec.agent?.id ?? exec.agent?.session?.id)
          const match = await lookupAnnotation(annotationId, exec.signal)
          if (!match) {
            throw new DocumentError('doc_annotation_image/not-found', 'No annotation matches that ID.')
          }
          const { renderAnnotationImage } = await import('./review-render.js')
          return renderAnnotationImage(documents, { ...match, workspace, view, signal: exec.signal })
        },
      }),
    'scholia: annotation image tool',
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
