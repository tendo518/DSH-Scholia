import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DocumentError } from '../lib/errors.js'
import { run } from '../lib/process.js'
import type { RenderOutput } from './types.js'

export async function rasterize(
  pdf: string,
  directory: string,
  pages: number[],
  ppi: number,
  provider: 'pdf' | 'latex',
) {
  const outputs: RenderOutput[] = []
  for (const page of pages) {
    const target = join(directory, `page-${page}.png`)
    const result = await run('gs', [
      '-q',
      '-dNOPAUSE',
      '-dBATCH',
      '-dSAFER',
      '-sDEVICE=png16m',
      `-r${ppi}`,
      `-dFirstPage=${page}`,
      `-dLastPage=${page}`,
      '-o',
      target,
      pdf,
    ])
    if (result.spawnError)
      throw new DocumentError(
        `${provider}/render-missing`,
        'Rendering page images needs Ghostscript (`gs`), which could not be run.',
      )
    const written = await stat(target).catch(() => undefined)
    if (result.code !== 0 || !written?.size) {
      throw new DocumentError(
        `${provider}/render-failed`,
        result.stderr.trim() || `Ghostscript could not render page ${page}.`,
      )
    }
    outputs.push({ page, path: target })
  }
  return outputs
}
