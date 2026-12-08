import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { callRoute, createContext, scratch } from './helpers.mts'

async function imageSize(path: string) {
  const png = await readFile(path)
  assert.equal(png.toString('ascii', 1, 4), 'PNG')
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

export const cases = {
  async 'annotation images: an archived ID identifies the original PDF and crop after the source is gone'() {
    const source = '#set page(width: 200pt, height: 200pt, margin: 20pt)\nOriginal.'
    const file = 'paper.typ'
    const workspace = await scratch({ [file]: source })
    const host = await createContext(await scratch({}))
    const sessionId = 'test-session'
    const services = { sessions: { get: () => ({ header: { cwd: workspace } }) } }
    host.ctx.get = (<K extends keyof typeof services>(key: K) => services[key]) as typeof host.ctx.get
    const region = { x: 0.08, y: 0.08, w: 0.62, h: 0.4 }
    const words = { x: 0.1, y: 0.1, w: 0.25, h: 0.05 }
    let annotationId: string
    try {
      const built = await callRoute(host.plain, '/dsh-scholia/build', { file, sessionId })
      assert.equal(built.ok, true)
      const saved = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'add',
        file,
        sessionId,
        annotations: [
          {
            kind: 'area',
            page: 1,
            rects: [words],
            selectionRect: region,
            comment: 'Look at the figure',
            revision: built.value.version,
          },
        ],
      })
      assert.equal(saved.ok, true)
      const [mark] = saved.value.created
      annotationId = mark.id
      assert.deepEqual(mark.selectionRect, region)
      assert.deepEqual(await imageSize((await host.annotationImage({ annotationId })).path), [296, 208])
      const archived = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'archive',
        file,
        sessionId,
        ids: [annotationId],
      })
      assert.deepEqual(archived.value.annotations, [])
      await writeFile(join(workspace, file), source.replace('200pt', '280pt'))
      const updated = await callRoute(host.plain, '/dsh-scholia/build', { file, sessionId, fresh: true })
      assert.equal(updated.ok, true)
      assert.notEqual(updated.value.version, built.value.version)
      await unlink(join(workspace, file))
      const ignore = join(workspace, '.dsh-scholia', '.gitignore')
      await unlink(ignore)
      const args = { annotationId, view: 'page' }
      const [full, crop] = await Promise.all([
        host.annotationImage(args),
        host.annotationImage({ annotationId }),
      ])
      assert.equal(await readFile(ignore, 'utf8'), '*\n')
      assert.equal(full.page, 1)
      assert.deepEqual(await imageSize(full.path), [400, 400])
      assert.deepEqual(await imageSize(crop.path), [296, 208])
      assert.match(host.tools.get('doc_annotation_image')!.renderOutput(args, full), /page 1.*read_image/)
    } finally {
      await host.dispose()
    }
    const other = await createContext(await scratch({ [file]: source }))
    try {
      await assert.rejects(other.annotationImage({ annotationId }), {
        code: 'doc_annotation_image/version-unavailable',
      })
    } finally {
      await other.dispose()
    }
  },
  async 'annotation images: older IDs still open saved standalone PDFs after the Host restarts'() {
    const workspace = await scratch({
      'paper.tex': String.raw`\documentclass{article}
\begin{document}
A distinct section.
\end{document}`,
    })
    const host = await createContext(workspace)
    const file = 'export.pdf'
    const annotationId = 'ann_1234567890abcdef'
    try {
      const latex = await callRoute(host.plain, '/dsh-scholia/build', { file: 'paper.tex' })
      assert.equal(latex.ok, true)
      await copyFile(latex.value.pdfPath, join(workspace, file))
      const pdf = await callRoute(host.plain, '/dsh-scholia/build', { file })
      assert.equal(pdf.ok, true)
      const saved = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'add',
        file,
        annotations: [
          { kind: 'point', page: 1, x: 0.2, y: 0.2, comment: 'Look here', revision: pdf.value.version },
        ],
      })
      assert.equal(saved.ok, true)
      const key = createHash('sha1').update(join(workspace, file)).digest('hex').slice(0, 16)
      const path = join(process.env.DSH_HOME!, 'storages', 'dsh-plugin-scholia', 'annotations', `${key}.json`)
      const old = JSON.parse(await readFile(path, 'utf8'))
      old.annotations[0].id = annotationId
      await writeFile(path, JSON.stringify(old))
      const archived = await callRoute(host.plain, '/dsh-scholia/annotations', {
        action: 'archive',
        file,
        ids: [annotationId],
      })
      assert.deepEqual(archived.value.deletedIds, [annotationId])
    } finally {
      await host.dispose()
    }
    const reopened = await createContext(workspace)
    try {
      const full = await reopened.annotationImage({ annotationId, view: 'page' })
      const crop = await reopened.annotationImage({ annotationId })
      assert.equal(crop.page, 1)
      assert.ok((await imageSize(crop.path))[1] < (await imageSize(full.path))[1])
      await assert.rejects(reopened.annotationImage({ annotationId: 'ann_0000000000000000' }), {
        code: 'doc_annotation_image/not-found',
      })
    } finally {
      await reopened.dispose()
    }
  },
}
