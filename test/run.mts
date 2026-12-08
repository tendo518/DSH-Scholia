/**
 * Test entry point: run every `*.test.mts` in order and report.
 *
 * Set `DSH_DOC_TEST_KEEP=1` to keep generated projects for inspection.
 */

import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The Host resolves its storage root once, when it is first imported, so this has
// to happen before any test loads the plugin.
const sandbox = await mkdtemp(join(tmpdir(), 'dsh-scholia-suite-'))
process.env.DSH_HOME = join(sandbox, 'home')
process.env.DSH_SCHOLIA_TEST_WORKSPACE = join(sandbox, 'workspace')

import { repoRoot } from './helpers.mts'

try {
  await cp(join(repoRoot, 'examples'), join(sandbox, 'workspace', 'examples'), { recursive: true })
  const only = process.argv[2]
  const files = (await readdir(join(repoRoot, 'test')))
    .filter((name) => name.endsWith('.test.mts'))
    .filter((name) => only === undefined || name.includes(only))
    .sort()

  let failed = 0
  let total = 0
  for (const file of files) {
    const suite = await import(join(repoRoot, 'test', file))
    const cases: Record<string, () => void | Promise<void>> = suite.cases ?? { [suite.name]: suite.run }
    for (const [name, run] of Object.entries(cases)) {
      total += 1
      const started = Date.now()
      try {
        await run()
        console.log(`  ok   ${name} (${Date.now() - started}ms)`)
      } catch (error) {
        failed += 1
        console.log(`  FAIL ${name} (${Date.now() - started}ms)`)
        console.log(`       ${error instanceof Error ? error.message : error}`)
      }
    }
  }

  console.log(`\n${total - failed}/${total} passed`)
  process.exitCode = failed === 0 ? 0 : 1
} finally {
  if (process.env.DSH_DOC_TEST_KEEP === '1') console.log(`Kept test workspace at ${sandbox}`)
  else await rm(sandbox, { recursive: true, force: true })
}
