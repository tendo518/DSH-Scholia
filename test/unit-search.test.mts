import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createFinder } from '../src/client/pdf.ts'
import type { PdfDocument, ViewerModule, MatchCounts } from '../src/client/types.js'

// CHANGELOG.md “Annotations”: search is document-wide and delegates matching
// to PDF.js. This is the adapter boundary: PDF.js supplies page and count events.
function openSearch() {
  const events = new EventEmitter()
  const commands: { query?: string; findPrevious?: boolean; highlightAll?: boolean }[] = []
  const pages: number[] = []
  const counts: MatchCounts[] = []
  const document = { numPages: 3 } as PdfDocument
  let activeDocument: PdfDocument | undefined
  let navigation: { page: number; pagesCount: number } | undefined
  const viewer: ViewerModule = {
    EventBus: class {
      on = events.on.bind(events)
      dispatch = events.emit.bind(events)
    },
    PDFFindController: class {
      pageMatches = []
      pageMatchesLength = []
      constructor({ linkService }: ConstructorParameters<ViewerModule['PDFFindController']>[0]) {
        navigation = linkService
      }
      setDocument(pdf: PdfDocument) {
        activeDocument = pdf
      }
    },
  }
  events.on('find', (command) => commands.push(command))
  const finder = createFinder(viewer, document, {
    onPage: (page) => pages.push(page),
    onState: (_state, matches) => {
      if (matches) counts.push(matches)
    },
  })
  assert.equal(activeDocument, document)
  assert.ok(navigation)
  return { finder, navigation, events, pages, counts, commands }
}

export const cases = {
  'search: submit the requested phrase and highlight matches across the open document'() {
    const { finder, navigation, commands } = openSearch()
    finder.search('peer review')
    assert.equal(navigation.pagesCount, 3)
    assert.equal(commands.length, 1)
    assert.equal(commands[0].query, 'peer review')
    assert.equal(commands[0].highlightAll, true)
  },
  'search: previous and next requests retain the query and use opposite directions'() {
    const { finder, commands } = openSearch()
    finder.search('lemma', { again: true, previous: true })
    finder.search('lemma', { again: true })
    assert.deepEqual(
      commands.map((command) => [command.query, command.findPrevious === true]),
      [
        ['lemma', true],
        ['lemma', false],
      ],
    )
  },
  'search: an off-page match reveals the target page and reports the viewer’s match count'() {
    const { navigation, events, pages, counts } = openSearch()
    navigation.page = 3
    events.emit('updatefindmatchescount', { matchesCount: { current: 2, total: 2 } })
    assert.deepEqual(pages, [3])
    assert.deepEqual(counts, [{ current: 2, total: 2 }])
  },
  'search: no matches replaces the previous count with zero'() {
    const { events, counts } = openSearch()
    events.emit('updatefindcontrolstate', { state: 0, matchesCount: { current: 1, total: 1 } })
    events.emit('updatefindcontrolstate', { state: 1, matchesCount: { current: 0, total: 0 } })
    assert.deepEqual(counts.at(-1), { current: 0, total: 0 })
  },
}
