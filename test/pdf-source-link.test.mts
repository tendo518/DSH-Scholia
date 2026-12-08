import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { routes } from '../build/shared/document.js'
import { findQuoteMatches } from '../build/client/text-geometry.js'
import { callRoute, createContext, scratch } from './helpers.mts'

const file = 'out/paper.pdf'
const quote = 'The harbor is three miles from the pier.'
const source = `% Field notes\n\n${quote}\\par\n\nA second paragraph.\n`

async function selectQuote(pdf: Buffer) {
  const task = getDocument({ data: new Uint8Array(pdf), useSystemFonts: true })
  try {
    const page = await (await task.promise).getPage(1)
    const { width, height, transform } = page.getViewport({ scale: 1 })
    const items = (await page.getTextContent()).items.flatMap((item) => ('str' in item ? [item] : []))
    const rects = findQuoteMatches(items, quote, width, height).next().value
    assert.ok(rects?.length, 'the actual PDF text layer contains the annotation quote')
    return { pageSizes: { 1: { width, height, transform } }, annotations: [{ page: 1, rects }] }
  } finally {
    await task.destroy()
  }
}

export const cases = {
  async 'raw PDF: a confirmed external SyncTeX pair locates an included file and expires on changes'() {
    const workspace = await scratch({
      'out/.keep': '',
      'paper.tex': String.raw`\documentclass{article}
\begin{document}
\input{chapters/harbor.tex}
\end{document}`,
      'chapters/harbor.tex': source,
    })
    // Simulate another editor or build system producing both artifacts outside Scholia.
    execFileSync(
      'pdflatex',
      ['-synctex=1', '-interaction=nonstopmode', '-halt-on-error', '-output-directory=out', 'paper.tex'],
      {
        cwd: workspace,
      },
    )
    const host = await createContext(workspace)
    const pdfPath = join(workspace, file)
    const indexPath = join(workspace, 'out/paper.synctex.gz')
    const original = await readFile(pdfPath)
    const index = await readFile(indexPath)
    const plainIndex = join(workspace, 'out/paper.synctex')
    try {
      const opened = await callRoute(host.plain, routes.build, { file })
      assert.equal(opened.ok, true)
      assert.deepEqual(Buffer.from(opened.value.pdfBase64, 'base64'), original)
      assert.equal(opened.value.sourceMap, undefined)
      const revision = { file, version: opened.value.version, pdfDigest: opened.value.pdfDigest }
      const selection = await selectQuote(original)
      const resolve = (sourceLink?: string) =>
        callRoute(host.plain, routes.resolve, { ...revision, ...selection, sourceLink })
      const associate = () => callRoute(host.plain, routes.sourceLink, revision)
      assert.equal((await resolve()).value.matches[0].quality, 'unavailable')
      const linked = await associate()
      assert.equal(linked.ok, true, JSON.stringify(linked.error))
      assert.equal(linked.value.kind, 'synctex')
      assert.match(linked.value.source, /[/\\]paper\.tex$/)
      const mapped = await resolve(linked.value.id)
      assert.equal(mapped.value.matches[0].file, 'chapters/harbor.tex')
      assert.equal(mapped.value.matches[0].line, 3)
      assert.ok(mapped.value.matches[0].snippet.includes(quote))
      assert.equal((await resolve('wrong association')).value.sourceLinkUnavailable, true)
      assert.equal(
        (await callRoute(host.plain, routes.sourceLink, { ...revision, pdfDigest: '0'.repeat(64) })).error
          .code,
        'pdf/source-link-stale',
      )

      // A replaced index invalidates the old association. An uncompressed pair can be linked again.
      await rm(indexPath)
      assert.equal((await resolve(linked.value.id)).value.sourceLinkUnavailable, true)
      assert.equal((await associate()).error.code, 'pdf/source-index-unavailable')
      const text = gunzipSync(index).toString('utf8')
      await writeFile(plainIndex, text.replace('{1\n', '{2\n'))
      assert.equal((await associate()).error.code, 'pdf/source-index-invalid')
      await writeFile(plainIndex, text)
      const reattached = await associate()
      assert.equal(reattached.ok, true, JSON.stringify(reattached.error))
      assert.notEqual(reattached.value.id, linked.value.id)

      await rename(join(workspace, 'chapters/harbor.tex'), join(workspace, 'chapters/old.tex'))
      await writeFile(join(workspace, 'chapters/harbor.tex'), `${source}\nAn edit after the PDF build.\n`)
      const stale = await resolve(reattached.value.id)
      assert.equal(stale.value.sourceLinkUnavailable, true)
      assert.equal(stale.value.matches[0].line, null)
      assert.equal((await associate()).error.code, 'pdf/source-link-stale')
      assert.deepEqual(await readFile(pdfPath), original)
      await assert.rejects(access(join(workspace, '.dsh-scholia', 'latex')), { code: 'ENOENT' })
    } finally {
      await host.dispose()
    }
  },
}
