/**
 * The raw PDF path: a document with no source behind it.
 */

import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { callRoute, check, cleanup, createContext, equal, scratch } from './helpers.mts'

export const name = 'pdf: preview without a source'

export async function run() {
  // Build a Typst document first and keep its PDF: a real file, not a fixture.
  const seed = await createContext()
  const built = await callRoute(seed.plain, '/dsh-scholia/build', {
    sessionId: 'test-session',
    file: 'examples/demo.typ',
  })
  check(built.ok, 'seed build')

  const workspace = await scratch({})
  try {
    await copyFile(built.value.pdfPath, join(workspace, 'paper.pdf'))
    const { plain } = await createContext(workspace)

    const pdf = await callRoute(plain, '/dsh-scholia/build', { sessionId: 'test-session', file: 'paper.pdf' })
    check(pdf.ok, `pdf build failed: ${JSON.stringify(pdf.error)}`)
    equal(pdf.value.compiler, 'none', 'no compiler runs for a plain PDF')
    equal(pdf.value.pageCount, built.value.pageCount, 'page count comes from the file')
    check(pdf.value.pdfBase64.length > 1000, 'the bytes are handed to the preview')
    check(pdf.value.retainedPdfPath, 'the preview retains a copy for review')
    equal(
      await readFile(join(workspace, '.dsh-scholia', '.gitignore'), 'utf8'),
      '*\n',
      'retained PDF ignore rule',
    )

    // There is no source, so mapping reports nothing rather than guessing.
    const resolved = await callRoute(plain, '/dsh-scholia/resolve', {
      sessionId: 'test-session',
      file: 'paper.pdf',
      pageSizes: { 1: { width: 396.85, height: 538.58 } },
      annotations: [{ page: 1, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.03 }] }],
    })
    check(resolved.ok, 'resolve succeeds')
    equal(resolved.value.matches[0].line, null, 'no source line is invented')

    // Annotations still work: they are page marks now, not source marks.
    const added = await callRoute(plain, '/dsh-scholia/annotations', {
      action: 'add',
      sessionId: 'test-session',
      file: 'paper.pdf',
      pageCount: pdf.value.pageCount,
      annotations: [{ page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.04, quote: 'Some text', comment: 'Check this' }],
    })
    check(added.ok, 'annotation on a PDF')
    equal(added.value.created.length, 1, 'one annotation created')
  } finally {
    await cleanup(workspace)
  }
}
