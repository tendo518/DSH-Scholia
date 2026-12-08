import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Annotation } from '../src/shared/document.js'
import { DocumentError } from '../build/lib/errors.js'
import { callRoute, createContext, scratch } from './helpers.mts'

export const cases = {
  async 'preview: Typst and LaTeX warnings survive the build response'() {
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
        const result = await callRoute(host.plain, '/dsh-scholia/build', { file })
        assert.equal(result.ok, true)
        assert.equal(result.value.pageCount, 1)
        assert.ok(
          result.value.diagnostics.some(
            (entry: { severity: string; message: string }) =>
              entry.severity === 'warning' && message.test(entry.message),
          ),
        )
      }
    } finally {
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
  async 'agent tools: each tool rejects a call missing its required target'() {
    const host = await createContext(await scratch({}))
    try {
      await assert.rejects(host.annotationImage({ file: 'paper.typ' }), {
        code: 'doc_annotation_image/id-required',
      })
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
