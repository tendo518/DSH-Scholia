/**
 * The agent-facing render tool.
 */

import { check, createContext, equal } from './helpers.mts'

export const name = 'typst: render tool'

export async function run() {
  const { render } = await createContext()

  const pages = await render({ file: 'examples/demo.typ', format: 'png', pages: '1' })
  equal(pages.outputs.length, 1, 'one page rendered')
  equal(pages.pageCount, 2, 'page count')
  check(pages.outputs[0].path.endsWith('page-1.png'), 'output path')

  const pdf = await render({ file: 'examples/demo.typ', format: 'pdf' })
  equal(pdf.pageCount, 2, 'pdf page count')
}
