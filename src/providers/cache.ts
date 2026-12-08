import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { CompiledBuild } from './types.js'

export function fileVersion({ dev, ino, size, mtimeMs, ctimeMs }: Stats) {
  return `${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}`
}

export async function sourcesMatch(build: CompiledBuild) {
  for (const source of build.sources) {
    const info = await stat(source.path).catch(() => undefined)
    if (info === undefined || fileVersion(info) !== source.version) return false
  }
  return true
}
