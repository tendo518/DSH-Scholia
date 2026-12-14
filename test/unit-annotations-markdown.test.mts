import assert from 'node:assert/strict'
import {
  annotationRecord,
  formatAnnotationsMarkdown,
  locateAnnotations,
  parseAnnotationsMarkdown,
  sourceOf,
} from '../src/client/annotations-markdown.ts'
import type { Annotation, SourceMatch } from '../src/shared/document.js'

// An export is read by people and by programs, and comes back through Import.
const rect = { x: 0.25, y: 0.75, w: 0.5, h: 0.03 }
const mark: Annotation = {
  ...rect,
  rects: [rect],
  id: 'ann_0123456789abcdef_a',
  color: 1,
  page: 2,
  revision: 'v1',
  quote: 'An example',
  comment: 'Give a citation.',
  status: 'open',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}
const pageSize = { width: 460, height: 350 }
const moved = { page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.03004 }] }
const mapped: SourceMatch = { quality: 'mapped', file: 'ch.typ', line: 7, column: 3, snippet: '' }

function exported(records: Parameters<typeof formatAnnotationsMarkdown>[1]) {
  return formatAnnotationsMarkdown(
    {
      document: 'paper/main.typ',
      pageCount: 3,
      sourceMap: 'tinymist',
      exportedAt: '2026-02-03T04:05:06.000Z',
    },
    records,
  )
}

export const cases = {
  'export: each annotation is readable prose and a JSON record': () => {
    const located = locateAnnotations([mark], 'v1', new Map())
    const text = exported([annotationRecord(located.located[0], mapped, [pageSize, pageSize, pageSize])])
    assert.match(text, /^# Annotations for `paper\/main\.typ`$/m)
    assert.match(text, /^- Annotations: 1 \(1 open, 0 resolved\)$/m)
    assert.match(text, /^- Source locations: tinymist$/m)
    assert.match(text, /^## 1\. Page 2 · Text · Open$/m)
    assert.match(text, /^Source: `ch\.typ:7:3`$/m)
    assert.match(text, /^> An example$/m)
    assert.match(text, /^Give a citation\.$/m)
    const record = JSON.parse(text.match(/````json\n([\s\S]*?)\n````/)![1])
    assert.deepEqual(record.rects, [rect])
    assert.deepEqual(record.pageSize, pageSize)
    assert.equal(record.source.file, 'ch.typ')
  },

  'export: a relocated mark reports where it is and where it was': () => {
    const lost = { ...mark, id: 'lost', revision: 'old', comment: 'Lost.' }
    const pending = { ...mark, id: 'pending', revision: 'old', comment: 'Pending.' }
    const stale = { ...mark, id: 'moved', revision: 'old', comment: 'Moved.' }
    const { located, queries } = locateAnnotations(
      [stale, lost, pending, mark],
      'v1',
      new Map([
        ['moved', moved],
        ['lost', null],
      ]),
    )
    assert.deepEqual(
      located.map((entry) => entry.location),
      ['relocated', 'lost', 'pending', 'current'],
    )
    // A lost mark has nothing to map, so it must not borrow another mark's answer.
    assert.deepEqual(queries[1], { page: 0, rects: [] })
    assert.deepEqual(queries[2], { page: 0, rects: [] })
    assert.equal(annotationRecord(located[2], mapped, []).source, null)
    const text = exported(
      located.map((entry) =>
        annotationRecord(entry, entry.location === 'relocated' ? mapped : undefined, [
          pageSize,
          pageSize,
          pageSize,
        ]),
      ),
    )
    assert.match(text, /^## 1\. Page 3 · Text · Open$/m)
    assert.match(text, /^Location: relocated from page 2 · Source: `ch\.typ:7:3`$/m)
    assert.match(text, /^## 2\. Page 2 · Text · Open$/m)
    assert.match(text, /^Location: lost; recorded on page 2$/m)
    assert.match(text, /^## 3\. Page 2 · Text · Open$/m)
    assert.match(text, /^Location: not resolved yet; recorded on page 2$/m)
  },

  'export: comments and quotes that look like Markdown survive a round trip': () => {
    const tricky: Annotation = {
      ...mark,
      comment:
        'Line one\n\n```json\n{"comment": "decoy"}\n```\n# Not a heading\n````json\n{"page": 1,"comment":"decoy","rects":[{"x":0,"y":0,"w":1,"h":1}]}\n````',
      quote: 'First line\nSecond line',
      status: 'resolved',
      kind: 'area',
    }
    const located = locateAnnotations([tricky], 'v1', new Map()).located
    const record = annotationRecord(
      located[0],
      { quality: 'miss', line: null, column: null, file: null, snippet: null },
      [pageSize, pageSize],
    )
    const text = exported([record])
    assert.match(text, /^## 1\. Page 2 · Area · Resolved$/m)
    assert.match(text, /^> First line\n> Second line$/m)
    assert.match(text, /^Source: no source location at this position$/m)
    const parsed = parseAnnotationsMarkdown(text)
    assert.equal(parsed.records.length, 1)
    assert.deepEqual(parsed.records[0].comment.split('\n'), tricky.comment.split('\n'))
    assert.equal(parsed.records[0].quote, tricky.quote)
    assert.equal(parsed.records[0].status, 'resolved')
    assert.equal(parsed.records[0].kind, 'area')
  },

  'export: import reads positions, ignores other content and reports the PDF': () => {
    const located = locateAnnotations(
      [{ ...mark, revision: 'old' }],
      'now',
      new Map([[mark.id, moved]]),
    ).located
    const record = annotationRecord(located[0], undefined, [pageSize, pageSize])
    const text =
      formatAnnotationsMarkdown({ document: 'p.pdf', pageCount: 2, pdfDigest: 'a'.repeat(64) }, [record]) +
      '````json\n{"comment": "no page"}\n````\n````json\nnot json\n````\n'
    const parsed = parseAnnotationsMarkdown(text)
    assert.equal(parsed.pdfDigest, 'a'.repeat(64))
    assert.equal(parsed.records.length, 1)
    assert.deepEqual(parsed.records[0].rects, [{ x: 0.1, y: 0.2, w: 0.4, h: 0.03 }])
    assert.equal(parsed.records[0].page, 3)
    assert.equal(parsed.records[0].location, 'relocated')
    assert.equal(parseAnnotationsMarkdown('# Nothing here\n').records.length, 0)
    assert.equal(parseAnnotationsMarkdown(text).pdfDigest?.length, 64)
  },

  'export: a source line keeps its precision': () => {
    assert.equal(sourceOf(undefined), null)
    assert.equal(
      sourceOf({ quality: 'unavailable', line: null, column: null, file: null, snippet: null }),
      null,
    )
    assert.deepEqual(sourceOf({ ...mapped, column: null, quality: 'nearby' }), {
      file: 'ch.typ',
      line: 7,
      column: null,
      quality: 'nearby',
    })
    const nearby = annotationRecord(
      locateAnnotations([mark], 'v1', new Map()).located[0],
      { ...mapped, quality: 'nearby' },
      [],
    )
    assert.match(exported([nearby]), /^Source: `ch\.typ:7:3` \(nearby line\)$/m)
  },
}
