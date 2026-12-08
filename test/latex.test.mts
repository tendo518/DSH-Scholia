import type { SyncBox } from '../build/providers/synctex.js'
/**
 * The LaTeX path on a single-file project: build, mapping, diagnostics.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { callRoute, check, cleanup, createContext, equal, scratch } from './helpers.mts'
import { parseSynctex } from '../build/providers/synctex.js'

/** The synctex index the build wrote, wherever the build root put it. */
function findIndex(root: string) {
  const walk = (directory: string): string | undefined => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.synctex.gz')) return join(directory, entry.name)
      if (!entry.isDirectory()) continue
      const found = walk(join(directory, entry.name))
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(root)
}

/**
 * The widest **text line** on a page.
 *
 * A page's own box is also wide, but its centre falls in the blank space below the
 * last line, where a correct resolver answers "no line" — so the height has to look
 * like a line, not a page.
 */
function pickBox(
  parsed: ReturnType<typeof parseSynctex>,
  page: number,
  predicate: (line: number, box: SyncBox) => boolean,
) {
  const root = parsed.pages.get(page)?.root
  if (root === undefined) return undefined
  let best: SyncBox | undefined
  const walk = (box: SyncBox) => {
    const isLine = box.height > 2 && box.height < 40
    if (
      predicate(box.line, box) &&
      isLine &&
      box.width > 20 &&
      (best === undefined || box.width > best.width)
    )
      best = box
    for (const child of box.children) walk(child)
  }
  walk(root)
  return best
}

export const name = 'latex: build and mapping'

const SOURCE = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section{Summary}
This short document exists so the preview has something believable to render.
\section{A formula}
\begin{equation}
  \int_0^1 x^2\,dx = 1/3
\end{equation}
\end{document}
`

export async function run() {
  const workspace = await scratch({ 'main.tex': SOURCE })
  try {
    const { plain } = await createContext(workspace)

    const built = await callRoute(plain, '/dsh-scholia/build', {
      sessionId: 'test-session',
      file: 'main.tex',
    })
    check(built.ok, `latex build failed: ${JSON.stringify(built.error)}`)
    check(built.value.compiler.startsWith('latexmk'), 'built with latexmk')

    // Ask where the heading is according to the index, then send the coordinates a
    // client would send for a mark drawn over it. Reading the box's own position
    // keeps the test honest about the unit scale: a parser that shrank every
    // coordinate would still pass a self-consistent check, and did.
    const index = findIndex(workspace)
    check(index !== undefined, 'the build wrote a synctex index')
    const parsed = parseSynctex(readFileSync(index))
    const headingBox = pickBox(parsed, 1, (line) => line > 0)
    check(headingBox !== undefined, 'the index has a box with a source line')

    // Draw the mark exactly over that box: a synctex box records its baseline and
    // ascent, so the line occupies `y - height` to `y`.
    const size = { width: 612, height: 792 }
    const resolved = await callRoute(plain, '/dsh-scholia/resolve', {
      version: built.value.version,
      sessionId: 'test-session',
      file: 'main.tex',
      pageSizes: { 1: size },
      annotations: [
        {
          page: 1,
          rects: [
            {
              x: headingBox.x / size.width,
              y: (headingBox.y - headingBox.height) / size.height,
              w: headingBox.width / size.width,
              h: headingBox.height / size.height,
            },
          ],
        },
      ],
    })
    check(resolved.ok, 'latex resolve succeeds')
    const [mapped] = resolved.value.matches
    check(typeof mapped.line === 'number', `no source line: ${JSON.stringify(mapped)}`)
    equal(mapped.column, null, 'SyncTeX supplies no source column')
    check(mapped.snippet.length > 0, 'the snippet is not empty')
    equal(mapped.file, 'main.tex', 'the mark maps back to the file that printed it')

    // A broken document reports a diagnostic instead of a silent empty PDF.
    const { plain: brokenRoutes } = await createContext(
      await scratch({
        'bad.tex': '\\documentclass{article}\n\\begin{document}\n\\undefinedmacro\n\\end{document}\n',
      }),
    )
    const broken = await callRoute(brokenRoutes, '/dsh-scholia/build', {
      sessionId: 'test-session',
      file: 'bad.tex',
    })
    check(!broken.ok, 'a broken document fails the build')
    equal(broken.error.code, 'latex/compile-failed', 'failure code')
  } finally {
    await cleanup(workspace)
  }
}
