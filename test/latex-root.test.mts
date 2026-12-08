import type { SyncBox } from '../build/providers/synctex.js'
/**
 * Root discovery: the IEEE example is opened from one of its sections.
 *
 * This is the case that broke in the wild — the workspace was the repository root
 * rather than the project directory.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { callRoute, check, cleanup, createContext, equal, exampleWorkspace } from './helpers.mts'
import { parseSynctex } from '../build/providers/synctex.js'

export const name = 'latex: root discovery and cross-file mapping'

export async function run() {
  const { plain } = await createContext()
  const file = 'examples/latex/sections/method.tex'

  const built = await callRoute(plain, '/dsh-scholia/build', { sessionId: 'test-session', file })
  check(built.ok, `build from a section failed: ${JSON.stringify(built.error)}`)
  check(built.value.pdfRelative.includes('main.pdf'), `built the root document: ${built.value.pdfRelative}`)

  // Read the index the build wrote and ask about a box that belongs to the section.
  // The build lands under the workspace, mirroring the project's own path.
  const buildRoot = join(exampleWorkspace(), '.dsh-scholia', 'latex')
  const findIndex = (directory: string): string | undefined => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && entry.name === 'main.synctex.gz') return join(directory, entry.name)
      if (!entry.isDirectory()) continue
      const found = findIndex(join(directory, entry.name))
      if (found !== undefined) return found
    }
    return undefined
  }
  try {
    const index = findIndex(buildRoot)
    check(index !== undefined, 'the build wrote a synctex index')
    const parsed = parseSynctex(readFileSync(index))

    let target: { line: number; x: number; y: number } | undefined
    const walk = (box: SyncBox) => {
      for (const child of box.children) {
        const source = parsed.inputs.get(child.tag) ?? ''
        if (
          target === undefined &&
          child.line > 0 &&
          child.width > 60 &&
          child.height > 4 &&
          source.endsWith('method.tex')
        ) {
          target = { line: child.line, x: child.x + child.width / 2, y: child.y }
        }
        walk(child)
      }
    }
    walk(parsed.pages.get(1)!.root!)
    check(target !== undefined, 'the index mentions the section')

    const size = { width: 612, height: 792 }
    const resolved = await callRoute(plain, '/dsh-scholia/resolve', {
      version: built.value.version,
      sessionId: 'test-session',
      file,
      pageSizes: { 1: size },
      annotations: [
        {
          page: 1,
          rects: [
            {
              x: (target.x - 30) / size.width,
              y: (target.y - 4) / size.height,
              w: 120 / size.width,
              h: 8 / size.height,
            },
          ],
        },
      ],
    })
    check(resolved.ok, 'resolve succeeds')
    const [match] = resolved.value.matches
    // The claim worth testing is which file a mark belongs to: the section, not the
    // root document that includes it. The exact line is a sampling result — several
    // points vote, and an adjacent line is a documented outcome — so pinning it here
    // would test the corpus rather than the resolver.
    equal(
      match?.file,
      'examples/latex/sections/method.tex',
      'the mark maps back to the section, not the root',
    )
    check(
      Number.isInteger(match?.line) && match.line > 0,
      `a line was reported: ${JSON.stringify(match?.line)}`,
    )
    check((match?.snippet ?? '').length > 0, 'the snippet is not empty')
  } finally {
    await cleanup(buildRoot)
  }
}
