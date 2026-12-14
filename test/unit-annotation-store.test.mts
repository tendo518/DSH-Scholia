import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createAnnotationStore } from '../build/host/annotations.js'
import { DocumentError } from '../build/lib/errors.js'
import { scratch } from './helpers.mts'

// README.md “Routes and storage”, CHANGELOG.md “Annotations”, and the panel's
// user-facing messages for a missing comment, page or annotation.
const rect = { x: 0.25, y: 0.75, w: 0.5, h: 0.03 }
const mark = { ...rect, rects: [rect], page: 2, quote: 'An example', comment: 'Give a citation.' }
async function fixture() {
  const workspace = await scratch({})
  const directory = join(workspace, 'storage')
  return {
    directory,
    store: createAnnotationStore(directory),
    file: join(workspace, 'paper.typ'),
    other: join(workspace, 'appendix/paper.typ'),
  }
}

export const cases = {
  async 'annotations: snapshots survive reopening, share bytes per version, and are released with their last mark'() {
    const { file, directory, store } = await fixture()
    const visual = { ...mark, snapshot: '/9j/2Q==', revision: 'before', kind: 'area' }
    const added = (
      await store(file, { action: 'add', annotations: [visual, visual, { ...visual, revision: 'after' }] })
    ).annotations
    assert.equal(added[0].snapshotKey, added[1].snapshotKey)
    assert.notEqual(added[0].snapshotKey, added[2].snapshotKey)
    const reopened = createAnnotationStore(directory)
    const ids = added.map((m) => m.id)
    const read = async () => (await reopened(file, { action: 'snapshots', ids })).snapshots
    assert.equal(Object.keys((await read()) ?? {}).length, 2)
    assert.equal((await reopened(file, { action: 'list' })).snapshots, undefined)
    await reopened(file, { action: 'delete', ids: [ids[0]] })
    assert.equal(Object.keys((await read()) ?? {}).length, 2)
    await reopened(file, { action: 'delete', ids: ids.slice(1) })
    assert.deepEqual(await read(), {})
  },
  async 'annotations: two documents with the same filename have independent batches'() {
    const { file, other, store } = await fixture()
    await store(file, { action: 'add', pageCount: 2, annotations: [mark] })
    assert.deepEqual((await store(other, { action: 'list' })).annotations, [])
    await store(other, {
      action: 'add',
      pageCount: 2,
      annotations: [{ ...mark, comment: 'Different file.' }],
    })
    assert.deepEqual(
      (await store(file, { action: 'list' })).annotations.map((a) => a.comment),
      [mark.comment],
    )
  },
  async 'annotations: all eight colours are distinct and survive reopening the store'() {
    const { file, directory, store } = await fixture()
    const annotations = Array.from({ length: 8 }, (_, i) => ({ ...mark, comment: `Remark ${i}` }))
    const added = (await store(file, { action: 'add', pageCount: 2, annotations })).annotations
    assert.equal(added.length, 8)
    assert.ok(added.every((entry) => Number.isInteger(entry.color)))
    assert.equal(new Set(added.map((entry) => entry.color)).size, 8)
    const colours = (entries: typeof added) => Object.fromEntries(entries.map((a) => [a.comment, a.color]))
    const reopened = await createAnnotationStore(directory)(file, { action: 'list' })
    assert.deepEqual(colours(reopened.annotations), colours(added))
  },
  async 'annotations: a mark on the final page retains its quote, rectangle and comment'() {
    const { file, directory, store } = await fixture()
    await store(file, { action: 'add', pageCount: 2, annotations: [mark] })
    const entries = (await createAnnotationStore(directory)(file, { action: 'list' })).annotations
    assert.equal(entries.length, 1)
    const { page, quote, rects, comment } = entries[0]
    assert.deepEqual(
      { page, quote, rects, comment },
      { page: 2, quote: mark.quote, rects: [rect], comment: mark.comment },
    )
  },
  async 'annotations: an empty comment cannot create a mark'() {
    const { file, store } = await fixture()
    await assert.rejects(
      store(file, { action: 'add', annotations: [{ ...mark, comment: '' }] }),
      DocumentError,
    )
    assert.deepEqual((await store(file, { action: 'list' })).annotations, [])
  },
  async 'annotations: a mark beyond the last known page is rejected'() {
    const { file, store } = await fixture()
    await assert.rejects(store(file, { action: 'add', pageCount: 1, annotations: [mark] }), DocumentError)
    assert.deepEqual((await store(file, { action: 'list' })).annotations, [])
  },
  async 'annotations: an import adds new marks with their status and skips the ones already present'() {
    const { file, directory, store } = await fixture()
    const added = (await store(file, { action: 'add', pageCount: 3, annotations: [mark] })).annotations
    const exported = { ...added[0], status: 'resolved', updatedAt: '2026-05-06T07:08:09.000Z' }
    const fresh = { ...exported, comment: 'Second.', createdAt: 'yesterday' }
    const first = await store(file, {
      action: 'import',
      pageCount: 3,
      annotations: [{ ...exported, page: 3 }, fresh, fresh],
    })
    assert.equal(first.skipped, 2)
    assert.equal(first.created?.length, 1)
    const [second] = first.created!
    assert.equal(second.comment, 'Second.')
    assert.equal(second.status, 'resolved')
    assert.equal(second.updatedAt, '2026-05-06T07:08:09.000Z')
    assert.ok(!Number.isNaN(Date.parse(second.createdAt)))
    assert.notEqual(second.id, exported.id)
    const reopened = createAnnotationStore(directory)
    assert.equal((await reopened(file, { action: 'list' })).annotations.length, 2)
    // Reading the same records again changes nothing.
    const again = await reopened(file, {
      action: 'import',
      annotations: [exported, { ...second, id: 'foreign' }],
    })
    assert.equal(again.created?.length, 0)
    assert.equal(again.skipped, 2)
    assert.equal((await reopened(file, { action: 'list' })).annotations.length, 2)
  },
  async 'annotations: an import with a page beyond the document saves nothing'() {
    const { file, store } = await fixture()
    const valid = { ...mark, page: 1, comment: 'Fine.' }
    await assert.rejects(
      store(file, { action: 'import', pageCount: 1, annotations: [valid, mark] }),
      DocumentError,
    )
    assert.deepEqual((await store(file, { action: 'list' })).annotations, [])
  },
  async 'annotations: updating an absent ID reports failure and leaves existing comments intact'() {
    const { file, store } = await fixture()
    await store(file, { action: 'add', annotations: [mark] })
    await assert.rejects(
      store(file, { action: 'update', id: 'absent', patch: { comment: 'Replacement' } }),
      DocumentError,
    )
    assert.deepEqual(
      (await store(file, { action: 'list' })).annotations.map((a) => a.comment),
      [mark.comment],
    )
  },
}
