import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { SourceMapKind } from '../shared/document.js'
import { parseSynctex, resolveSynctex } from './synctex.js'
import { resolveSourceSpans } from './typst-source.js'
import type { QueryPoint, SourceHit } from './types.js'

export interface SourceLocator {
  kind: SourceMapKind
  resolve(queries: QueryPoint[][]): Promise<(SourceHit | undefined)[]>
  isCurrent?(): Promise<boolean>
}

export async function synctexLocator(path: string, entry: string): Promise<SourceLocator | undefined> {
  const info = await stat(path).catch(() => undefined)
  if (!info?.size) return undefined
  return {
    kind: 'synctex',
    resolve: async (queries) => {
      const parsed = parseSynctex(await readFile(path))
      return resolveSynctex(parsed, queries, (file) => resolve(dirname(entry), file))
    },
    async isCurrent() {
      const current = await stat(path).catch(() => undefined)
      return current?.ino === info.ino && current.ctimeMs === info.ctimeMs && current.size === info.size
    },
  }
}

export function tinymistLocator(
  options: Omit<Parameters<typeof resolveSourceSpans>[0], 'queries'>,
): SourceLocator {
  return { kind: 'tinymist', resolve: (queries) => resolveSourceSpans({ ...options, queries }) }
}
