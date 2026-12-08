import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { callRoute, check, createContext, equal, scratch } from './helpers.mts'
import type { Annotation } from '../src/shared/document.js'

export const name = 'annotations: concurrent mutations survive a host reload'

export async function run() {
  const file = 'comments.typ'
  const workspace = await scratch({ [file]: 'Hello' })
  const host = await createContext(workspace)
  const update = async (body: object) => {
    const result = await callRoute(host.plain, '/dsh-scholia/annotations', { file, ...body })
    check(result.ok, JSON.stringify(result.error))
    return result.value as { annotations: Annotation[]; created?: Annotation[] }
  }
  const adds = await Promise.all(
    Array.from({ length: 12 }, (_, index) => update({ action: 'add', comment: `mark ${index}` })),
  )
  const ids = adds.map((result) => result.created![0].id)
  equal(new Set(ids).size, 12, 'every concurrent add has an independent ID')
  await Promise.all(
    ids.map((id, index) =>
      index % 2 === 0
        ? update({ action: 'update', id, patch: { comment: 'revised' } })
        : update({ action: 'delete', ids: [id] }),
    ),
  )
  const failed = await callRoute(host.plain, '/dsh-scholia/annotations', { file, action: 'add', comment: '' })
  equal(failed.error?.code, 'typst/empty-comment', 'a rejected mutation leaves the queue available')
  const { annotations } = await update({ action: 'list' })
  equal(
    annotations.map((mark) => mark.id).sort(),
    ids.filter((_, i) => i % 2 === 0).sort(),
    'all deletes and updates persist',
  )
  check(
    annotations.every((mark) => mark.comment === 'revised'),
    'all comments are updated',
  )
  await host.dispose()
  const next = await createContext(workspace)
  const list = await callRoute(next.plain, '/dsh-scholia/annotations', { file, action: 'list' })
  equal(list.value.annotations, annotations, 'fresh activation reads the same marks')
  const directory = join(process.env.DSH_HOME!, 'storages/dsh-plugin-scholia/annotations')
  const files = await readdir(directory)
  check(
    files.every((entry) => !entry.endsWith('.tmp')),
    'atomic writes release their temporary files',
  )
  const records = await Promise.all(
    files.map((entry) => readFile(join(directory, entry), 'utf8').then((text) => JSON.parse(text))),
  )
  check(
    records.some((store) => store.file === join(workspace, file) && store.version === 1),
    'existing storage format is preserved',
  )
  await next.dispose()
}
