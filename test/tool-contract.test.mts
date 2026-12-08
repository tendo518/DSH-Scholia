import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Annotation } from '../src/shared/document.js'
import { DocumentError } from '../build/lib/errors.js'
import { selectPages } from '../build/lib/pages.js'
import { callRoute, createContext, scratch } from './helpers.mts'

// Public doc_render.pages example, doc_annotations list/delete parameters,
// and README.md “Routes and storage” (JSON object request and error envelope).
export const cases = {
  'render pages: the documented range and list include both endpoints'() {
    assert.deepEqual(selectPages('1-3,5', 5), [1, 2, 3, 5])
  },
  'render pages: the only page in a single-page document is selectable'() {
    assert.deepEqual(selectPages('1', 1), [1])
  },
  async 'doc_render: PDFs with Typst or LaTeX warnings return lossless JSON'() {
    const host = await createContext(
      await scratch({
        'font.typ': '#set page(numbering: "1")\n#set text(font: "Scholia Missing Font")\nText.',
        'warning.tex': String.raw`\documentclass{article}
\begin{document}
\PackageWarningNoLine{scholia}{Diagnostic without a source location}
Text.
\end{document}`,
      }),
    )
    try {
      for (const [file, message] of [
        ['font.typ', /scholia missing font/i],
        ['warning.tex', /without a source location/],
      ] as const) {
        const args = { file, format: 'pdf' }
        const result = await host.render(args)
        assert.equal(result.pageCount, 1)
        assert.ok(
          result.diagnostics.some((entry) => entry.severity === 'warning' && message.test(entry.message)),
        )
        assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
        const tool = host.tools.get('doc_render')!
        const brief = tool.renderOutput(args, result)
        assert.match(brief, /^Rendered /)
        assert.match(brief, /PDF:/)
        if (file === 'warning.tex') assert.doesNotMatch(brief, message)
        else assert.match(brief, message)
        assert.match(tool.renderOutput({ ...args, showDiagnostics: true }, result), message)
      }
    } finally {
      await host.dispose()
    }
  },
  async 'doc_render: page requests are bounded, leave earlier artifacts readable, and reject empty selections'() {
    const workspace = await scratch({
      'long.typ': Array.from({ length: 14 }, (_, i) => `Page ${i + 1}`).join('\n#pagebreak()\n'),
    })
    const host = await createContext(workspace)
    try {
      const file = 'long.typ'
      const first = await host.render({ file, format: 'svg' })
      assert.equal(first.pageCount, 14)
      assert.deepEqual(
        first.outputs.map(({ page }) => page),
        Array.from({ length: 12 }, (_, i) => i + 1),
      )
      assert.match(host.tools.get('doc_render')!.renderOutput({}, first), /2 more requested pages/)
      const second = await host.render({ file, pages: '12-14', ppi: 40 })
      assert.deepEqual(
        second.outputs.map(({ page }) => page),
        [12, 13, 14],
      )
      assert.match(await readFile(first.outputs[0].path, 'utf8'), /^<svg/)
      const third = await host.render({ file, pages: '12', ppi: 72 })
      const firstPng = second.outputs[0].path
      const secondPng = third.outputs[0].path
      assert.notEqual(firstPng, secondPng)
      assert.ok((await readFile(firstPng)).readUInt32BE(16) < (await readFile(secondPng)).readUInt32BE(16))
      await assert.rejects(host.render({ file, pages: '99' }), { code: 'doc_render/page-not-found' })
      await assert.rejects(host.render({ file, pages: '1, two' }), { code: 'doc_render/invalid-pages' })
    } finally {
      await host.dispose()
    }
  },
  async 'doc_render: an unavailable rasterizer returns the original PDF with an explanation'() {
    const workspace = await scratch({ 'one.typ': 'One page.' })
    const host = await createContext(workspace)
    const path = process.env.PATH
    try {
      const pdf = await host.render({ file: 'one.typ', format: 'pdf' })
      await copyFile(pdf.outputs[0].path, join(workspace, 'one.pdf'))
      process.env.PATH = workspace
      const result = await host.render({ file: 'one.pdf', pages: '1' })
      assert.deepEqual(result.outputs, [{ page: 0, path: join(workspace, 'one.pdf') }])
      assert.match(
        host.tools.get('doc_render')!.renderOutput({}, result),
        /Returned the full PDF.*Ghostscript/,
      )
    } finally {
      if (path === undefined) delete process.env.PATH
      else process.env.PATH = path
      await host.dispose()
    }
  },
  async 'agent annotations: list returns the reader’s marks and deleting one ID leaves its neighbour'() {
    const host = await createContext(await scratch({ 'paper.typ': 'Text.' }))
    const file = 'paper.typ'
    try {
      const added = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'add',
        file,
        annotations: ['First', 'Second'].map((comment) => ({
          page: 1,
          x: 0.1,
          y: 0.2,
          w: 0.3,
          h: 0.04,
          quote: 'Text.',
          comment,
        })),
      })
      assert.equal(added.ok, true)
      const tool = host.tools.get('doc_annotations')!
      async function list() {
        const result = (await tool.execute({ action: 'list', file }, {})) as {
          annotations: { annotation: Annotation }[]
        }
        return result.annotations.map((row) => row.annotation)
      }
      const marks = await list()
      assert.deepEqual(marks.map((row) => row.comment).sort(), ['First', 'Second'])
      const first = marks.find((row) => row.comment === 'First')!
      assert.equal(first.quote, 'Text.')
      await assert.rejects(tool.execute({ file, action: 'delete' }, {}), {
        code: 'typst/annotation-ids-required',
      })
      const args = { file, action: 'delete', ids: [first.id, 'missing'] }
      const deleted = await tool.execute(args, {})
      assert.match(tool.renderOutput(args, deleted), /Deleted 1/)
      assert.match(tool.renderOutput(args, deleted), /IDs not found: missing/)
      assert.deepEqual(deleted, JSON.parse(JSON.stringify(deleted)))
      const retried = await tool.execute(args, {})
      assert.match(tool.renderOutput(args, retried), /Deleted 0/)
      assert.deepEqual(
        (await list()).map((row) => row.comment),
        ['Second'],
      )
    } finally {
      await host.dispose()
    }
  },
  async 'doc_annotations: a damaged store is reported and preserved on delete'() {
    const workspace = await scratch({ 'paper.typ': 'Text.' })
    const host = await createContext(workspace)
    const file = join(workspace, 'paper.typ')
    const key = createHash('sha1').update(file).digest('hex').slice(0, 16)
    const directory = join(process.env.DSH_HOME!, 'storages', 'dsh-plugin-scholia', 'annotations')
    const store = join(directory, `${key}.json`)
    try {
      await mkdir(directory, { recursive: true })
      await writeFile(store, '{ damaged JSON')
      const tool = host.tools.get('doc_annotations')!
      await assert.rejects(tool.execute({ file, action: 'list' }, {}), {
        code: 'typst/annotation-store-invalid',
      })
      await assert.rejects(tool.execute({ file, action: 'delete', ids: ['missing'] }, {}), {
        code: 'typst/annotation-store-invalid',
      })
      assert.equal(await readFile(store, 'utf8'), '{ damaged JSON')
    } finally {
      await host.dispose()
    }
  },
  async 'agent tools: each tool rejects a call missing the required file'() {
    const host = await createContext(await scratch({}))
    try {
      await assert.rejects(host.render({}), DocumentError)
      await assert.rejects(host.tools.get('doc_annotations')!.execute({ action: 'list' }, {}), DocumentError)
    } finally {
      await host.dispose()
    }
  },
  async 'transport: JSON values that are not objects produce an error envelope'() {
    const host = await createContext(await scratch({}))
    try {
      for (const body of [null, [], 'not an object']) {
        const reply = await callRoute(host.plain, '/dsh-scholia/status', body)
        assert.equal(reply.ok, false, `body ${JSON.stringify(body)}`)
        assert.ok(typeof reply.error?.code === 'string' && reply.error.code.length > 0)
        assert.ok(typeof reply.error.message === 'string' && reply.error.message.length > 0)
        assert.ok(Object.hasOwn(reply.error, 'details'))
      }
    } finally {
      await host.dispose()
    }
  },
}
