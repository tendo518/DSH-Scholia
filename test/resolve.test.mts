/**
 * Page position to source line for Typst, through tinymist's preview server.
 */

import { callRoute, check, createContext } from './helpers.mts'

export const name = 'typst: source mapping'

export async function run() {
  const { plain } = await createContext()
  const built = await callRoute(plain, '/dsh-scholia/build', {
    sessionId: 'test-session',
    file: 'examples/demo.typ',
  })
  check(built.ok, 'build before mapping')

  // 14cm x 19cm page; the "= Summary" heading sits near the top-left.
  const size = { width: 396.85, height: 538.58 }
  const resolved = await callRoute(plain, '/dsh-scholia/resolve', {
    version: built.value.version,
    sessionId: 'test-session',
    file: 'examples/demo.typ',
    pageSizes: { 1: size },
    annotations: [
      {
        page: 1,
        rects: [{ x: 45 / size.width, y: 118 / size.height, w: 200 / size.width, h: 14 / size.height }],
      },
      { page: 1, rects: [{ x: 0.05, y: 0.9, w: 0.4, h: 0.03 }] },
    ],
  })
  check(resolved.ok, 'resolve succeeds')
  const [heading, blank] = resolved.value.matches
  check(typeof heading.line === 'number', 'a heading maps to a line')
  check(heading.snippet.includes('= Summary'), `snippet shows the heading: ${heading.snippet}`)
  check(blank.line === null, 'an empty area reports no match')
}
