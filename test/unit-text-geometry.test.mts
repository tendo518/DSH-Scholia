import assert from 'node:assert/strict'
import type { TextItem } from '../src/client/types.js'
import {
  boxesInRect,
  findQuoteRects,
  joinText,
  mergeLineBoxes,
  relocateAnnotation,
  splitColumns,
  textInRect,
} from '../src/client/text-geometry.ts'

// Synthetic PDF text items on a 1000 × 1000 pt page. Inputs use a top-left
// origin so each expected rectangle can be read directly from the fixture.
const size = 1000
function word(str: string, x: number, top: number, width = 80): TextItem {
  return { str, width, transform: [10, 0, 0, 10, x, size - top - 10] }
}
const anchor = (quote: string) => ({
  id: 'mark',
  page: 3,
  x: 0.1,
  y: 0.2,
  w: 0.08,
  h: 0.01,
  rects: [],
  quote,
  comment: 'check',
  color: 0,
  status: 'open' as const,
  createdAt: '',
  updatedAt: '',
})
const relocate = (quote: string, ...pages: TextItem[][]) =>
  relocateAnnotation(
    anchor(quote),
    pages.map(() => ({ width: size, height: size })),
    async (page) => pages[page - 1],
    new AbortController().signal,
  )
const wholePage = { x: 0, y: 0, w: 1, h: 1 }

// See the annotation lifecycle in docs/DESIGN.md.
export const cases = {
  'selection: a wrapped word loses its break hyphen, an inline compound keeps its hyphen'() {
    const words = [word('An exam-', 100, 50), word('ple', 100, 80), word('of peer-review', 100, 110)]
    assert.equal(joinText(words, size), 'An example of peer-review')
  },
  'selection: the marquee quotes only the text under it'() {
    const words = [word('inside', 100, 200), word('outside', 650, 200)]
    assert.equal(textInRect(words, { x: 0.08, y: 0.18, w: 0.15, h: 0.09 }, size, size), 'inside')
  },
  'selection: an empty region has neither text nor snapped boxes'() {
    const words = [word('heading', 50, 30)]
    const blank = { x: 0.7, y: 0.7, w: 0.1, h: 0.1 }
    assert.equal(textInRect(words, blank, size, size), '')
    assert.deepEqual(boxesInRect(words, blank, size, size), [])
  },
  'selection: neighbouring runs on the same line form a single highlight'() {
    const boxes = boxesInRect([word('side', 100, 100), word(' by side', 185, 100)], wholePage, size, size)
    const lines = mergeLineBoxes(boxes)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].x, 0.1)
    assert.ok(Math.abs(lines[0].x + lines[0].w - 0.265) < 1e-9)
  },
  'selection: two columns sharing baselines keep separate highlights in reading order'() {
    const items = [word('A', 100, 100), word('B', 100, 200), word('C', 600, 100), word('D', 600, 200)]
    const boxes = splitColumns(boxesInRect(items, wholePage, size, size)).flatMap(mergeLineBoxes)
    assert.deepEqual(
      boxes.map(({ x, y }) => [x, y].map((n) => Math.round(n * size))),
      [
        [100, 100],
        [100, 200],
        [600, 100],
        [600, 200],
      ],
    )
    assert.ok(
      boxes.every((box) => box.x + box.w < 0.5 || box.x > 0.5),
      'each highlight stays on one side of the gutter',
    )
  },
  'anchor: a quote survives dehyphenation and reflow onto two lines'() {
    const items = [word('exam-', 400, 200), word('ple', 100, 300)]
    const boxes = findQuoteRects(items, 'example', size, size)
    assert.deepEqual(
      boxes?.map((box) => Math.round(box.y * size)),
      [200, 300],
    )
  },
  'anchor: a unique single-character Chinese quote follows the glyph'() {
    const boxes = findQuoteRects([word('序', 400, 600)], '序', size, size)
    assert.equal(boxes?.[0]?.y, 0.6, 'the selected character is present at y=0.6')
  },
  'anchor: the closest of fifty repeated quotes wins, including the final occurrence'() {
    const items = Array.from({ length: 50 }, (_, i) => word('record', 100, i * 20))
    const boxes = findQuoteRects(items, 'record', size, size, { x: 0.14, y: 0.985 })
    assert.equal(boxes?.[0]?.y, 0.98, 'the mark was centred on the last occurrence')
  },
  'anchor: deleting the quote leaves no replacement match'() {
    assert.equal(
      findQuoteRects([word('unrelated paragraph', 400, 600)], 'old heading', size, size),
      undefined,
    )
  },
  async 'anchor: a quote follows its text across pages even after the original page disappears'() {
    assert.equal(
      (await relocate('Records from the station', [word('Records from the station', 100, 200)], []))?.page,
      1,
    )
  },
  async 'anchor: fuzzy matching tolerates casing, punctuation, and small insertions, removals or substitutions'() {
    for (const text of [
      'The amber compas points north',
      'THE AMBER COMPASS – POINTS NORTH.',
      'The ambber compass points north',
      'The ambar compass points north',
    ]) {
      assert.equal(
        (await relocate('The amber compass points north', [], [word(text, 100, 200)]))?.page,
        2,
        text,
      )
    }
    assert.equal((await relocate('观测仪器正在测量温度', [word('观测仪器正在测量湿度', 100, 200)]))?.page, 1)
  },
  async 'anchor: deleted or equally similar text has no current placement'() {
    assert.equal(
      await relocate('The amber compass points north', [word('A separate discussion', 100, 200)]),
      null,
    )
    const repeated = [word('The amber compas points north', 100, 200)]
    assert.equal(await relocate('The amber compass points north', repeated, repeated), null)
    assert.equal(await relocate('', repeated), null)
  },
}
