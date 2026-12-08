import assert from 'node:assert/strict'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { DocumentError } from '../build/lib/errors.js'
import { createProjectResolver } from '../build/providers/latex-project.js'
import { lookupSynctex, parseSynctex } from '../build/providers/synctex.js'
import { scratch } from './helpers.mts'

// examples/latex/README.md describes the order: magic comment, self, inclusion.
const preamble = '\\documentclass{article}\n'
async function rootOf(files: Record<string, string>, opened: string) {
  const workspace = await scratch(files)
  const project = await createProjectResolver(DocumentError)(join(workspace, opened), workspace)
  return { root: project.root, workspace }
}

// CHANGELOG.md “Fixed”: the innermost box identifies the source, even when
// the page box carries the same line number. One child file and one printed
// line on page 1. Coordinates are TeX scaled points (65536 sp per pt).
const index = Buffer.from(
  [
    'SyncTeX Version:1',
    'Input:1:book.tex',
    'Input:2:chapter.tex',
    'Output:pdf',
    'Magnification:1000',
    'Unit:1',
    'X Offset:0',
    'Y Offset:0',
    'Content:',
    '!415',
    '{1',
    '[1,27:0,6553600:6553600,6553600,0', // page, [0,100] × [0,100]
    '(1,8:655360,3932160:3932160,1966080,0', // paragraph, [10,70] × [30,60]
    'h2,27:1310720,3276800:1310720,655360,0', // text, [20,40] × [40,50]
    ')',
    ']',
    '}1',
    'Postamble:',
    'Count:3',
  ].join('\n'),
)

export const cases = {
  async 'latex root: follow indirect inclusions from a chapter to its document'() {
    const { root, workspace } = await rootOf(
      {
        'book.tex': preamble + '\\include{part}',
        'part.tex': '\\input{chapter}',
        'chapter.tex': 'A chapter.',
      },
      'chapter.tex',
    )
    assert.equal(root, join(workspace, 'book.tex'))
  },
  async 'latex root: a standalone document is its own root even if another document includes it'() {
    const { root, workspace } = await rootOf(
      { 'book.tex': preamble + '\\input{standalone}', 'standalone.tex': preamble },
      'standalone.tex',
    )
    assert.equal(root, join(workspace, 'standalone.tex'))
  },
  async 'latex root: explicit relative declaration wins over a documentclass in the opened file'() {
    const { root, workspace } = await rootOf(
      { 'book.tex': preamble, 'sub/leaf.tex': '% !TEX root = ../book.tex\n' + preamble },
      'sub/leaf.tex',
    )
    assert.equal(root, join(workspace, 'book.tex'))
  },
  async 'latex root: an orphan chapter reports the documented no-root error'() {
    await assert.rejects(rootOf({ 'orphan.tex': 'No root includes this.' }, 'orphan.tex'), {
      code: 'latex/no-root',
    })
  },
  'synctex: a point inside the paragraph but outside the text resolves to its containing box'() {
    assert.deepEqual(lookupSynctex(parseSynctex(index), 1, 55, 55), { file: 'book.tex', line: 8 })
  },
  'synctex: gzipped index selects the inner line even if the page has the same line number'() {
    assert.deepEqual(lookupSynctex(parseSynctex(gzipSync(index)), 1, 30, 45), {
      file: 'chapter.tex',
      line: 27,
    })
  },
  'synctex: a nearest line hit reports approximate precision'() {
    assert.deepEqual(lookupSynctex(parseSynctex(index), 1, 57, 64), {
      file: 'book.tex',
      line: 8,
      nearby: true,
    })
  },
  'synctex: a blank area or a page absent from the index has no source hit'() {
    const parsed = parseSynctex(index)
    assert.equal(lookupSynctex(parsed, 1, 95, 90), undefined)
    assert.equal(lookupSynctex(parsed, 2, 30, 45), undefined)
  },
}
