import assert from 'node:assert/strict'
import { reviewPrompt, presets, effectiveTemplate, checkTemplate } from '../src/client/review-prompt.ts'
import type { Annotation, SourceMatch } from '../src/shared/document.js'

// Verify the review template fields and PDF references described in docs/DESIGN.md.
const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }
const mark: Annotation = {
  ...rect,
  id: 'proof',
  color: 1,
  page: 1,
  rects: [rect],
  quote: 'First lemma',
  comment: 'Clarify the assumption.',
  status: 'open',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
}
const match: SourceMatch = { file: 'chapters/proof.tex', line: 17, column: 1, snippet: '\\section{Lemma}' }
function prompt(options: Partial<Parameters<typeof reviewPrompt>[0]> = {}) {
  return reviewPrompt({
    filePath: 'paper/main.tex',
    pageCount: 3,
    open: [mark],
    matches: [],
    placedOf: (entry) => entry,
    ...options,
  })
}

export const cases = {
  'review: batch text advertises both optional image modes once'() {
    const result = prompt({ open: [mark, { ...mark, id: 'second' }], onDemandImages: true })
    assert.equal(result.match(/doc_annotation_image/g)?.length, 1)
    assert.match(result, /PDF reference: proof · original page 1/)
    assert.match(result, /pass the PDF reference as annotationId to doc_annotation_image\. Use view "page"/)
    assert.doesNotMatch(prompt(), /PDF reference:|doc_annotation_image/)
  },
  'review: historical geometry and approximate source lines carry their provenance'() {
    assert.match(prompt({ originalOnly: () => true }), /original page 1/)
    assert.match(
      prompt({ matches: [{ ...match, column: null, quality: 'nearby' }] }),
      /line 17 \(nearby SyncTeX line\)/,
    )
  },
  'review: templates can reorder fields and use literal user text without expanding it again'() {
    const custom = effectiveTemplate({
      reviewPreset: 'visual',
      reviewTemplate: '{{request}}\n{{annotations}}',
      annotationTemplate: '{{comment}}\n{{quote}}',
    })
    const result = reviewPrompt(
      {
        filePath: 'secret.tex',
        pageCount: 2,
        open: [{ ...mark, comment: 'Explain {{pdfPath}}' }],
        matches: [match],
        placedOf: (entry) => entry,
        request: 'Please answer only.',
      },
      custom,
    )
    assert.equal(result, 'Overall request:\nPlease answer only.\nExplain {{pdfPath}}\n> First lemma')
    assert.deepEqual(effectiveTemplate({ reviewTemplate: 'custom' }, 'concise'), presets.concise)
  },
  'review: unknown fields, unclosed placeholders and missing comments reject a template'() {
    for (const annotation of ['{{delta}} {{comment}}', '{{comment', '{{sourceLine}}'])
      assert.throws(() => checkTemplate({ ...presets.source, annotation }))
    assert.throws(() => checkTemplate({ ...presets.source, message: '{{filePath}}' }))
    for (const template of Object.values(presets)) checkTemplate(template)
  },
  'review: original page geometry stays aligned with the image after reflow'() {
    const r = { x: 157 / 842, y: 110 / 474, w: 532 / 842, h: 39 / 474 }
    const original = {
      ...mark,
      ...r,
      kind: 'text' as const,
      originalSize: { width: 842, height: 474, transform: [1, 0, 0, -1, 0, 474] },
      rects: [r],
    }
    const review = {
      filePath: 'slides.pdf',
      pageCount: 41,
      open: [original],
      matches: [],
      placedOf: () => ({ page: 4, rects: [rect] }),
    }
    const template = {
      message: '{{annotations}}',
      annotation: '{{originalPage}} → {{page}}\n{{topLeft}}\n{{pdfRect}}\n{{comment}}',
    }
    assert.equal(
      reviewPrompt(review, template),
      '1 → 4\n(157, 110, 532, 39)\n(157, 325, 532, 39)\nClarify the assumption.',
    )
    original.originalSize.transform = [0, 1, 1, 0, -20, -30]
    assert.match(reviewPrompt(review, template), /\(140, 177, 39, 532\)/)
  },
  'review: older marks and legacy snapshot placeholders still work'() {
    const result = reviewPrompt(
      { filePath: 'old.pdf', pageCount: 2, open: [mark], matches: [], placedOf: (e) => e },
      { ...presets.visual, annotation: `${presets.visual.annotation}\nSnapshot: {{snapshot}}` },
    )
    assert.doesNotMatch(result, /Snapshot:/)
    assert.doesNotMatch(result, /Selection:|drawing rect:|Page size:/)
    assert.ok(result.includes(mark.quote) && result.includes(mark.comment))
  },
  'review: a source hit includes the file, line, snippet, quote and comment without page coordinates'() {
    const result = prompt({ matches: [match] })
    for (const detail of [
      'paper/main.tex',
      'chapters/proof.tex',
      'line 17',
      String(match.snippet),
      mark.quote,
      mark.comment,
    ]) {
      assert.ok(result.includes(detail), `missing ${detail}`)
    }
    assert.doesNotMatch(result, /\b[xy]\s*=\s*\d/i)
    assert.doesNotMatch(result, /\bdoc_annotation_image\b/)
  },
  'review: every open comment appears in the batch'() {
    const second = { ...mark, id: 'ending', quote: 'Conclusion', comment: 'Explain the consequence.' }
    const result = prompt({ open: [mark, second] })
    for (const entry of [mark, second]) {
      assert.ok(result.includes(entry.comment))
      assert.ok(result.includes(entry.quote))
    }
  },
  'review: a source hit in another directory disambiguates files sharing a basename'() {
    const result = prompt({ matches: [{ ...match, file: 'appendix/main.tex' }] })
    assert.ok(result.includes('appendix/main.tex'), 'the prompt must identify the matched appendix/main.tex')
  },
  'review: an old annotation without a verified source hit keeps its page location'() {
    const oldMark = { ...mark, sourceLine: 77, sourceFile: 'other.tex' }
    const result = prompt({ open: [oldMark] })
    assert.match(result, /page 1\b/i)
    assert.doesNotMatch(result, /line 77|other\.tex/)
  },
  'review: without a source hit, the prompt uses the relocated page and rectangle'() {
    const result = prompt({ placedOf: () => ({ page: 3, rects: [{ x: 0.75, y: 0.55, w: 0.15, h: 0.05 }] }) })
    assert.match(result, /page 3\b/i)
    for (const [axis, fraction] of Object.entries({ x: 0.75, y: 0.55, w: 0.15, h: 0.05 })) {
      const coordinate = new RegExp(`\\b${axis}\\s*=\\s*([0-9.]+)`, 'i').exec(result)
      assert.equal(Number(coordinate?.[1]), fraction, axis)
    }
    assert.ok(result.includes(mark.comment) && result.includes(mark.quote))
  },
  'review: a linked PDF cites verified LaTeX hits and keeps the original PDF reference'() {
    const result = prompt({
      filePath: 'export.pdf',
      sourceMap: 'synctex',
      matches: [match],
      onDemandImages: true,
    })
    assert.match(result, /chapters\/proof\.tex.*line 17/)
    assert.ok(result.includes('```latex'))
    assert.match(result, /external build/)
    assert.match(result, /PDF reference: proof · original page 1/)
    const fallback = prompt({ filePath: 'export.pdf', sourceMap: 'synctex' })
    assert.match(fallback, /page 1\b/)
    assert.doesNotMatch(fallback, /line 77|rebuilds automatically/)
  },
  'review: a raw PDF carries its page and quote and supplies no source line'() {
    const result = prompt({ filePath: 'export.pdf' })
    assert.match(result, /page 1\b/i)
    assert.ok(result.includes(mark.quote) && result.includes(mark.comment))
    assert.doesNotMatch(result, /\bline\s+\d+/i)
    assert.doesNotMatch(result, /edit (the )?[`']?\.(tex|typ)\b/i)
  },
}
