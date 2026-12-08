import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DocumentError } from '../build/lib/errors.js'
import { createTypstProvider } from '../build/providers/typst.js'
import { callRoute, createContext, exampleWorkspace, scratch } from './helpers.mts'

// Verify the provider and workspace behavior described in docs/DESIGN.md.
const build = '/dsh-scholia/build'
const changes = '/dsh-scholia/changes'
export const cases = {
  async 'preview: raw PDF bytes are preserved and change detection reports replacement without returning bytes'() {
    const workspace = await scratch({})
    const file = 'export.pdf'
    const original = join(exampleWorkspace(), 'examples/ieee-paper.pdf')
    await copyFile(original, join(workspace, file))
    const host = await createContext(workspace)
    try {
      const opened = await callRoute(host.plain, build, { file })
      assert.equal(opened.ok, true)
      assert.deepEqual(Buffer.from(opened.value.pdfBase64, 'base64'), await readFile(original))
      assert.equal(opened.value.sourceMap, undefined)
      assert.ok(opened.value.version)
      const version = opened.value.version
      assert.deepEqual((await callRoute(host.plain, changes, { file, version })).value, { changed: false })
      await writeFile(join(workspace, file), 'An external writer is still publishing the PDF.')
      assert.deepEqual((await callRoute(host.plain, changes, { file, version })).value, { changed: true })
      assert.equal((await callRoute(host.plain, build, { file })).ok, false)
    } finally {
      await host.dispose()
    }
  },
  async 'preview: even with a same-stem TeX source a raw PDF returns no inferred source hit'() {
    const workspace = await scratch({
      'paper.tex': '\\documentclass{article}\n\\begin{document}An unrelated source.\\end{document}',
    })
    await copyFile(join(exampleWorkspace(), 'examples/ieee-paper.pdf'), join(workspace, 'paper.pdf'))
    const host = await createContext(workspace)
    try {
      const reply = await callRoute(host.plain, '/dsh-scholia/resolve', {
        file: 'paper.pdf',
        pageSizes: { 1: { width: 612, height: 792 } },
        annotations: [{ page: 1, rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.04 }] }],
      })
      assert.equal(reply.ok, true)
      assert.equal(reply.value.matches.length, 1)
      assert.equal(reply.value.matches[0].line, null)
      assert.equal(reply.value.matches[0].file, null)
      assert.equal(reply.value.matches[0].quality, 'unavailable')
    } finally {
      await host.dispose()
    }
  },
  async 'preview: live and cold file sessions resolve relative paths against their recorded workspace'() {
    const repo = await scratch({ 'examples/demo.typ': '= Document from the selected repository' })
    const agentCwd = await scratch({ 'examples/demo.typ': '= Same name in the agent’s current directory' })
    const file = 'examples/ieee-paper.pdf'
    const bytes = await readFile(join(exampleWorkspace(), file))
    await copyFile(join(exampleWorkspace(), file), join(repo, file))
    const host = await createContext(agentCwd)
    const services = {
      sessions: { get: (id: string) => (id === 'live' ? { header: { cwd: repo } } : undefined) },
      sessionPersistence: {
        stat: async (id: string) => (id === 'cold' ? { header: { cwd: repo } } : undefined),
      },
    }
    host.ctx.get = (<K extends keyof typeof services>(key: K) => services[key]) as typeof host.ctx.get
    try {
      for (const sessionId of ['live', 'cold']) {
        const opened = await callRoute(host.plain, build, { file, sessionId })
        assert.equal(opened.ok, true, JSON.stringify(opened.error))
        assert.equal(opened.value.file, join(repo, file))
        assert.deepEqual(Buffer.from(opened.value.pdfBase64, 'base64'), bytes)
        const sameName = await callRoute(host.plain, build, { file: 'examples/demo.typ', sessionId })
        assert.equal(sameName.ok, true, JSON.stringify(sameName.error))
        assert.equal(sameName.value.file, join(repo, 'examples/demo.typ'))
        const annotations = await callRoute(host.plain, '/dsh-scholia/annotations', {
          action: 'list',
          file,
          sessionId,
        })
        assert.equal(annotations.value.file, join(repo, file))
      }
    } finally {
      await host.dispose()
    }
  },
  async 'preview: a missing document reports a structured failure'() {
    const host = await createContext(await scratch({}))
    try {
      for (const file of ['missing.pdf', 'examples/ieee-paper.pdf']) {
        const reply = await callRoute(host.plain, build, { file })
        assert.equal(reply.ok, false)
        assert.equal(reply.error.code, 'typst/not-found')
      }
    } finally {
      await host.dispose()
    }
  },
  async 'typst: missing compilers report failure for a valid source file'() {
    const workspace = await scratch({ 'entry.typ': 'A valid document.' })
    const provider = createTypstProvider({
      errorClass: DocumentError,
      resolveExecutable: async (name) => join(workspace, 'no-executables', name),
    })
    try {
      await assert.rejects(
        provider.build({ workspace, absolute: join(workspace, 'entry.typ') }),
        (error: unknown) => error instanceof DocumentError && /compiler|tinymist|typst/i.test(error.message),
      )
    } finally {
      provider.dispose()
    }
  },
  async 'typst: editing only an included file updates the preview page count'() {
    const workspace = await scratch({ 'book.typ': '#include "chapter.typ"', 'chapter.typ': 'One page.' })
    const host = await createContext(workspace)
    try {
      const before = await callRoute(host.plain, build, { file: 'book.typ' })
      assert.equal(before.ok, true)
      assert.equal(before.value.pageCount, 1)
      assert.equal(before.value.sourceMap, 'tinymist')
      const version = before.value.version
      assert.deepEqual((await callRoute(host.plain, changes, { file: 'book.typ', version })).value, {
        changed: false,
      })
      await writeFile(join(workspace, 'chapter.typ'), 'One page.\n#pagebreak()\nA second page.\n')
      const staleCheck = await callRoute(host.plain, changes, { file: 'book.typ', version })
      assert.deepEqual(staleCheck.value, { changed: true })
      assert.deepEqual(await readFile(before.value.pdfPath), Buffer.from(before.value.pdfBase64, 'base64'))
      const stale = await callRoute(host.plain, '/dsh-scholia/resolve', {
        file: 'book.typ',
        version: before.value.version,
        pageSizes: { 1: { width: 500, height: 500 } },
        annotations: [{ page: 1, rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.1 }] }],
      })
      assert.equal(stale.value.matches[0].quality, 'unavailable')
      const after = await callRoute(host.plain, build, { file: 'book.typ' })
      assert.equal(after.ok, true)
      assert.equal(after.value.pageCount, 2)
    } finally {
      await host.dispose()
    }
  },
}
