/**
 * The Typst path end to end: build, annotations, vendor files, tools.
 */

import { callRoute, check, createContext, equal } from './helpers.mts'

export const name = 'typst: build, annotations, vendor'

export async function run() {
  const { plain, tools } = await createContext()

  for (const route of [
    '/dsh-scholia/build',
    '/dsh-scholia/status',
    '/dsh-scholia/annotations',
    '/dsh-scholia/resolve',
    '/dsh-scholia/vendor',
  ]) {
    check(plain.has(route), `route ${route} is registered`)
  }
  equal([...tools.keys()].sort(), ['doc_annotation_image', 'doc_annotations'], 'tools')

  const built = await callRoute(plain, '/dsh-scholia/build', {
    sessionId: 'test-session',
    file: 'examples/demo.typ',
  })
  check(built.ok, `build failed: ${JSON.stringify(built.error)}`)
  check(built.value.pageCount >= 1, 'build reports pages')
  check(built.value.pdfBase64.length > 1000, 'build returns the PDF')

  const file = 'examples/demo.typ'
  await callRoute(plain, '/dsh-scholia/annotations', {
    action: 'delete',
    sessionId: 'test-session',
    file,
    ids: [],
  })

  const added = await callRoute(plain, '/dsh-scholia/annotations', {
    action: 'add',
    sessionId: 'test-session',
    file,
    pageCount: built.value.pageCount,
    annotations: [
      { page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.04, quote: 'Quarterly review', comment: 'Darker, please.' },
    ],
  })
  check(added.ok, 'annotation add succeeds')
  equal(added.value.created.length, 1, 'one annotation created')

  const listed = await callRoute(plain, '/dsh-scholia/annotations', {
    action: 'list',
    sessionId: 'test-session',
    file,
  })
  check(listed.value.annotations.length >= 1, 'annotation is listed back')
  equal(listed.value.annotations[0].quote, 'Quarterly review', 'quote survives a round trip')

  // A warm cache must not serve an output that disappeared underneath it.
  const { rm } = await import('node:fs/promises')
  await rm(built.value.pdfPath, { force: true })
  const rebuilt = await callRoute(plain, '/dsh-scholia/build', { sessionId: 'test-session', file })
  check(rebuilt.ok, `rebuild after a deleted output: ${JSON.stringify(rebuilt.error)}`)
  check(rebuilt.value.pdfBase64.length > 1000, 'rebuild returns a fresh PDF')

  const removed = await callRoute(plain, '/dsh-scholia/annotations', {
    action: 'delete',
    sessionId: 'test-session',
    file,
    ids: [added.value.created[0].id],
  })
  equal(removed.value.annotations.length, listed.value.annotations.length - 1, 'delete removes one')
}
