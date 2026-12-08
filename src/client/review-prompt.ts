import type { Annotation, Placement, ReviewConfig, ReviewPreset, SourceMatch } from '../shared/document.js'

const message =
  'Review feedback for `{{filePath}}` (pages: {{pageCount}})\n\n{{annotations}}\n\n{{request}}\n\n{{guidance}}'
export const presets = {
  source: { message, annotation: '{{number}}. {{location}}\n{{quote}}\n{{comment}}\n{{snippet}}' },
  visual: {
    message:
      'Review feedback for `{{filePath}}`\nPDF: {{pdfPath}}\nPages: {{pageCount}}\n\n{{annotations}}\n\n{{request}}\n\n{{guidance}}',
    annotation:
      'Comment {{number}} · original page {{originalPage}}\nSelection: {{kind}}\n{{quote}}\n{{comment}}',
  },
  concise: {
    message: 'Questions and feedback for `{{filePath}}`\n\n{{annotations}}\n\n{{request}}',
    annotation: '{{number}}. Page {{page}}\n{{quote}}\n{{comment}}',
  },
} satisfies Record<ReviewPreset, { message: string; annotation: string }>
export type ReviewTemplate = typeof presets.source
export function effectiveTemplate(config: ReviewConfig = {}, override?: ReviewPreset): ReviewTemplate {
  const base = presets[override ?? config.reviewPreset ?? 'source']
  if (override) return base
  return {
    message: config.reviewTemplate?.trim() || base.message,
    annotation: config.annotationTemplate?.trim() || base.annotation,
  }
}
const token = /{{\s*([A-Za-z][A-Za-z0-9]*)\s*}}/g
export function usesField(template: string, ...fields: string[]) {
  return Array.from(template.matchAll(token)).some((match) => fields.includes(match[1]))
}
const messageKeys = ['filePath', 'pdfPath', 'pageCount', 'annotations', 'request', 'guidance']
const annotationKeys = [
  'number',
  'page',
  'originalPage',
  'kind',
  'pageSize',
  'topLeft',
  'pdfRect',
  'rects',
  'location',
  'sourceStatus',
  'sourceFile',
  'sourceLine',
  'sourceColumn',
  'snippet',
  'quote',
  'comment',
  'snapshot',
]
export function checkTemplate(template: ReviewTemplate) {
  for (const [text, keys, required] of [
    [template.message, messageKeys, 'annotations'],
    [template.annotation, annotationKeys, 'comment'],
  ] as const) {
    if (/[{}]{2}/.test(text.replace(token, '')))
      throw new Error('Invalid template placeholder. Use {{field}}.')
    for (const [, key] of text.matchAll(token))
      if (!keys.includes(key)) throw new Error(`Unknown template field {{${key}}}.`)
    if (!usesField(text, required)) throw new Error(`Template requires {{${required}}}.`)
  }
}
/** A line with only absent inputs is omitted, including its literal label. Values are inserted once. */
function expand(text: string, fields: Record<string, string>) {
  return text
    .split('\n')
    .filter((line) => {
      const keys = Array.from(line.matchAll(token), (m) => m[1])
      return !keys.length || keys.some((key) => fields[key])
    })
    .map((line) => line.replace(token, (_, key: string) => fields[key] ?? ''))
    .join('\n')
    .trim()
}
interface Review {
  filePath: string
  pdfPath?: string
  pageCount: number
  open: Annotation[]
  matches: SourceMatch[]
  placedOf(annotation: Annotation): Placement
  originalOnly?(annotation: Annotation): boolean
  sourceMap?: string
  request?: string
  onDemandImages?: boolean
}
export function reviewPrompt(review: Review, template: ReviewTemplate = presets.source) {
  checkTemplate(template)
  const { filePath, pageCount } = review
  const pdf = /\.pdf$/i.test(filePath)
  const language = review.sourceMap === 'synctex' || /\.tex$/i.test(filePath) ? 'latex' : pdf ? 'text' : 'typ'
  const annotations = review.open
    .map((mark, index) => {
      const { page, rects } = review.placedOf(mark)
      const boxes = rects?.length ? rects : [mark]
      const size = mark.originalSize
      const original = mark.rects?.length ? mark.rects : [mark]
      const match = pdf && !review.sourceMap ? undefined : review.matches[index]
      const sourceFile = match?.line ? (match.file ?? filePath) : ''
      const sourceLine = match?.line
        ? `${match.line}${match.quality === 'nearby' ? ' (nearby SyncTeX line)' : ''}`
        : ''
      const fractions = boxes
        .map((rect) =>
          (['x', 'y', 'w', 'h'] as const).map((key) => `${key}=${rect[key].toFixed(2)}`).join(' '),
        )
        .join(' | ')
      const fmt = (n: number) => Number(n.toFixed(2))
      const geometry = size
        ? original.map((r) => [r.x * size.width, r.y * size.height, r.w * size.width, r.h * size.height])
        : []
      const transform = size?.transform
      const pdfBoxes =
        transform && transform.length === 6 && transform[0] * transform[3] !== transform[1] * transform[2]
          ? geometry.map(([x, y, w, h]) => {
              const [a, b, c, d, e, f] = transform
              const det = a * d - b * c
              const convert = (x: number, y: number) => [
                (d * (x - e) - c * (y - f)) / det,
                (a * (y - f) - b * (x - e)) / det,
              ]
              const [x1, y1] = convert(x, y),
                [x2, y2] = convert(x + w, y + h)
              return [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x1 - x2), Math.abs(y1 - y2)]
            })
          : []
      const coordinates = (values: number[][]) =>
        values.map((rect) => `(${rect.map(fmt).join(', ')})`).join(' | ')
      const body = expand(template.annotation, {
        number: String(index + 1),
        page: String(page),
        originalPage: String(mark.page),
        kind: mark.kind ?? '',
        pageSize: size ? `${fmt(size.width)} × ${fmt(size.height)}` : '',
        rects: fractions,
        topLeft: coordinates(geometry),
        pdfRect: coordinates(pdfBoxes),
        location: sourceLine
          ? `${sourceFile && sourceFile !== filePath ? `\`${sourceFile}\` · ` : ''}line ${sourceLine}`
          : `${review.originalOnly?.(mark) ? 'original ' : ''}page ${page}${review.onDemandImages ? '' : ` · ${fractions}`}`,
        sourceStatus: match?.line
          ? `${review.sourceMap ?? 'source map'} · ${match.quality === 'nearby' ? 'nearby line' : 'mapped'}`
          : match?.quality === 'miss'
            ? 'no source hit'
            : 'source mapping unavailable',
        sourceFile,
        sourceLine,
        sourceColumn: match?.column != null ? String(match.column) : '',
        snippet: match?.snippet ? `\`\`\`${language}\n${match.snippet}\n\`\`\`` : '',
        quote: mark.quote ? `> ${mark.quote}` : '',
        comment: mark.comment,
        snapshot: '',
      })
      return review.onDemandImages ? `${body}\nPDF reference: ${mark.id} · original page ${mark.page}` : body
    })
    .join('\n\n')
  const guidance = [
    'Follow the user’s comments and overall request. Answer questions directly. Make edits only when requested.',
    pdf
      ? review.sourceMap && review.matches.some((match) => match.line)
        ? 'Source locations refer to the linked SyncTeX build. Edit the linked LaTeX source only when requested. An external build publishes the updated PDF for the reader to reload.'
        : 'This preview has no source mapping. Read the relevant PDF page for context.'
      : 'For requested edits, use the document source and keep changes focused. Source positions reflect the send-time lookup. Match the quote if text has moved. The reader can refresh the PDF after edits.',
  ].join('\n')
  const text = expand(template.message, {
    filePath,
    pdfPath: review.pdfPath ?? (pdf ? filePath : ''),
    pageCount: String(pageCount),
    annotations,
    request: review.request?.trim() ? `Overall request:\n${review.request.trim()}` : '',
    guidance,
  })
  return review.onDemandImages
    ? `${text}\n\nIf visually useful, call doc_render with file ${JSON.stringify(filePath)}, annotationId, and mode precise (region) or full_page. An annotation ID selects the annotated PDF. For the current PDF use pages, and add quote for a crop. Then read_image on the returned PNG path. Look only when the task needs it.`
    : text
}
