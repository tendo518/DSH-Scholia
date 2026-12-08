import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { callRoute, createContext, scratch } from './helpers.mts'

async function imageSize(path: string) {
  const png = await readFile(path)
  assert.equal(png.toString('ascii', 1, 4), 'PNG')
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

export const cases = {
  async 'review images: archived IDs select the old PDF and page queries select the current PDF'() {
    const source =
      '#set page(width: 200pt, height: 200pt, margin: 20pt)\nA unique title.\n\n#rect(width: 100pt, height: 40pt, fill: red)'
    const workspace = await scratch({ 'paper.typ': source, 'another.typ': 'Different file.' })
    const host = await createContext(workspace)
    const file = 'paper.typ'
    const region = { x: 0.08, y: 0.08, w: 0.62, h: 0.4 }
    const words = { x: 0.1, y: 0.1, w: 0.25, h: 0.05 }
    try {
      const built = await callRoute(host.plain, '/dsh-scholia/build', { file })
      assert.equal(built.ok, true)
      const version = built.value.version
      await writeFile(
        join(workspace, file),
        source.replace('A unique title.', 'Different first page.\n#pagebreak()\nA unique title.'),
      )
      const updated = await callRoute(host.plain, '/dsh-scholia/build', { file, fresh: true })
      assert.equal(updated.value.pageCount, 2)
      assert.notEqual(updated.value.version, version)

      const saved = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'add',
        file,
        annotations: [
          {
            kind: 'area',
            page: 1,
            rects: [words],
            selectionRect: region,
            quote: 'A unique title.',
            comment: 'Look at the figure',
            revision: version,
          },
          { kind: 'point', page: 1, rects: [words], comment: 'Look at this point', revision: version },
        ],
      })
      const [mark, point] = saved.value.created
      assert.deepEqual(mark.selectionRect, region)
      const archived = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'archive',
        file,
        ids: [mark.id, point.id],
      })
      assert.deepEqual(archived.value.annotations, [])
      const {
        outputs: [full],
      } = await host.render({ file, mode: 'full_page', annotationId: mark.id, ppi: 72 })
      const {
        outputs: [crop],
        pageCount,
      } = await host.render({ file, mode: 'precise', annotationId: mark.id, ppi: 72 })
      assert.equal(pageCount, 1)
      assert.deepEqual(await imageSize(full.path), [200, 200])
      const [width, height] = await imageSize(crop.path)
      assert.ok(width >= 145 && height >= 100 && width < 200 && height < 200, `${width} × ${height}`)
      assert.match(
        host.tools
          .get('doc_render')!
          .renderOutput({}, await host.render({ file, mode: 'full_page', annotationId: mark.id })),
        /\(original\).*read_image/,
      )
      await assert.rejects(host.render({ file: 'another.typ', mode: 'precise', annotationId: mark.id }), {
        code: 'doc_render/annotation-not-found',
      })
      const oldPoint = await host.render({ file, mode: 'precise', annotationId: point.id })
      assert.equal(oldPoint.pageCount, 1)
      await assert.rejects(host.render({ file, mode: 'full_page', annotationId: mark.id, pages: '2' }), {
        code: 'doc_render/invalid-anchor',
      })
      const changed = await host.render({
        file,
        mode: 'precise',
        quote: mark.quote,
        pages: '2',
        ppi: 72,
      })
      assert.equal(changed.pageCount, 2)
      assert.equal(changed.outputs[0].page, 2)
      assert.ok((await imageSize(changed.outputs[0].path))[0] < width)
    } finally {
      await host.dispose()
    }
  },
  async 'review images: matching works on a LaTeX-backed PDF and refuses duplicate quotes'() {
    const workspace = await scratch({
      'paper.tex': String.raw`\documentclass{article}
\begin{document}
A distinct section.

Repeated words.

Repeated words.
\end{document}`,
    })
    const host = await createContext(workspace)
    try {
      const pdf = await host.render({ file: 'paper.tex', format: 'pdf' })
      await copyFile(pdf.outputs[0].path, join(workspace, 'export.pdf'))
      for (const file of ['paper.tex', 'export.pdf']) {
        const full = await host.render({ file, mode: 'full_page', pages: '1', ppi: 72 })
        const precise = await host.render({
          file,
          mode: 'precise',
          pages: '1',
          quote: 'A distinct section.',
          ppi: 72,
        })
        assert.ok((await imageSize(precise.outputs[0].path))[1] < (await imageSize(full.outputs[0].path))[1])
        await assert.rejects(host.render({ file, mode: 'precise', pages: '1', quote: 'Repeated words.' }), {
          code: 'doc_render/ambiguous-anchor',
        })
      }
    } finally {
      await host.dispose()
    }
  },
}
