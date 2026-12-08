import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { callRoute, check, createContext, equal, scratch } from './helpers.mts'

export const name = 'build: compiler failures discard stale results and recover after an edit'

export async function run() {
  const tex = (text: string) => `\\documentclass{article}\n\\begin{document}\n${text}\n\\end{document}\n`
  const cases = [
    {
      file: 'example.typ',
      valid: '= First draft',
      invalid: '#unknownFunction()',
      fixed: '= New draft',
      code: 'typst/compile-failed',
    },
    {
      file: 'example.tex',
      valid: tex('First draft'),
      invalid: tex('\\UnknownScholiaCommand'),
      fixed: tex('New draft'),
      code: 'latex/compile-failed',
    },
  ]
  for (const { file, valid, invalid, fixed, code } of cases) {
    const workspace = await scratch({ [file]: valid })
    const host = await createContext(workspace)
    const build = () => callRoute(host.plain, '/dsh-scholia/build', { file })
    const first = await build()
    check(first.ok && first.value.pageCount === 1, `initial build of ${file}`)
    const ignore = join(workspace, '.dsh-scholia', '.gitignore')
    equal(await readFile(ignore, 'utf8'), '*\n', `initial ignore rule for ${file}`)
    await unlink(ignore)
    await writeFile(join(workspace, file), invalid)
    const failed = await build()
    equal(failed.error?.code, code, `build rejects the previous PDF of ${file}`)
    equal(await readFile(ignore, 'utf8'), '*\n', `compiler output is ignored even when ${file} fails`)
    const custom = '*.pdf\n'
    await writeFile(ignore, custom)
    await writeFile(join(workspace, file), fixed)
    const recovered = await build()
    check(
      recovered.ok && recovered.value.pdfBase64 !== first.value.pdfBase64,
      `recovered build publishes new bytes for ${file}`,
    )
    equal(await readFile(ignore, 'utf8'), custom, `build preserves workspace ignore rules for ${file}`)
    await host.dispose()
  }
}
