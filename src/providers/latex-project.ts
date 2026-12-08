import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, basename, join, resolve } from 'node:path'
import type { ProviderOptions } from './types.js'

/** How long an inclusion scan stays warm. */
const INCLUSION_TTL_MS = 5000
/** `\input{...}`, `\include{...}` and friends, as LaTeX Workshop parses them. */
const INCLUDE_SIMPLE = /\\(?:input|include|subfile|InputIfFileExists)\s*\{([^}]+)\}/g
/** `\import{dir}{file}` and `\subimport{dir}{file}` take two arguments. */
const INCLUDE_PAIR = /\\(?:import|subimport)\s*\{([^}]*)\}\s*\{([^}]*)\}/g
/** A file that can serve as the entry point of a project. */
const ROOT_INDICATOR = /\\(?:documentclass|begin\s*\{document\})/

/**
 * List the files a LaTeX source pulls in.
 * @param source - the file contents.
 * @returns absolute paths, with `.tex` appended when the source omitted it.
 */
export function includedFiles(source: string) {
  const found: string[] = []
  for (const match of source.matchAll(INCLUDE_SIMPLE)) found.push(match[1].trim())
  for (const match of source.matchAll(INCLUDE_PAIR)) {
    const target = match[2].trim()
    found.push(target.includes('/') ? target : `${match[1].trim()}/${target}`)
  }
  return found.filter((entry) => entry.length > 0)
}

/**
 * Read a magic comment such as `% !TEX root = ../main.tex`.
 * @param source - the file contents.
 * @param key - the key to look for, lowercased.
 * @returns the value, trimmed, or undefined.
 */
export function readMagicComment(source: string, key: string) {
  const pattern = new RegExp(`^\\s*%\\s*!TEX\\s+${key}\\s*=\\s*(.+)$`, 'im')
  const found = pattern.exec(source)
  return found === null ? undefined : found[1].trim()
}

export function createProjectResolver(DocumentError: ProviderOptions['errorClass']) {
  const inclusionCache = new Map<string, { at: number; root?: string }>()
  /**
   * Find the document that includes a chapter.
   *
   * Mirrors LaTeX Workshop's third step: scan the workspace for `.tex` files that
   * are entry points themselves and that reach this file through `\\input`,
   * `\\include`, `\\import` and their relatives.
   * @param absolute - the file the user opened.
   * @param workspace - the workspace root to search.
   * @returns the root file, or undefined when the scan finds none.
   */
  async function findRootByInclusion(absolute: string, workspace: string) {
    const cacheKey = `${workspace}\u0000${absolute}`
    const cached = inclusionCache.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < INCLUSION_TTL_MS) return cached.root

    // Search outward from the file rather than inward from the workspace: the
    // opened file is always inside its project, while the workspace may be much
    // larger (a monorepo) or sit above it.
    const candidates = new Set<string>()
    let directory = dirname(absolute)
    for (let level = 0; level < 5; level += 1) {
      let entries: Dirent[] = []
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch {
        entries = []
      }
      for (const entry of entries) {
        if (!entry.isFile() || !/\.tex$/i.test(entry.name)) continue
        candidates.add(join(directory, entry.name))
      }
      const parent = dirname(directory)
      if (parent === directory) break
      directory = parent
    }
    if (candidates.size < 4) {
      for (const file of await listTexFiles(workspace)) candidates.add(file)
    }

    const sources = new Map<string, string>()
    for (const file of candidates) {
      const text = await readFile(file, 'utf8').catch(() => undefined)
      if (text === undefined || text.length > 2_000_000) continue
      sources.set(file, text)
    }

    // Walk backwards from the opened file: any entry point that reaches it is a
    // candidate, nearest hop first.
    const reached = new Map([[absolute, 0]])
    const queue = [absolute]
    let hops = 0
    while (queue.length > 0 && hops < 4) {
      const level = []
      for (const file of queue.splice(0, queue.length)) {
        for (const [candidate, text] of sources) {
          if (reached.has(candidate)) continue
          const targets = includedFiles(text).map((entry) => {
            const withExtension = /\.[a-z]+$/i.test(entry) ? entry : `${entry}.tex`
            return resolve(dirname(candidate), withExtension)
          })
          if (!targets.includes(file)) continue
          reached.set(candidate, hops + 1)
          level.push(candidate)
        }
      }
      queue.push(...level)
      hops += 1
    }

    let root
    for (const [candidate] of [...reached.entries()].sort((left, right) => left[1] - right[1])) {
      if (candidate === absolute) continue
      if (!ROOT_INDICATOR.test(sources.get(candidate) ?? '')) continue
      root = candidate
      break
    }

    inclusionCache.set(cacheKey, { at: Date.now(), root })
    return root
  }

  /**
   * List `.tex` files under a workspace, skipping what is never a document.
   * @param workspace - the root to walk.
   * @returns absolute paths, bounded.
   */
  async function listTexFiles(workspace: string) {
    const found: string[] = []
    const skip = new Set(['node_modules', '.git', 'build', '.dsh-scholia'])
    const walk = async (directory: string) => {
      if (found.length >= 400) return
      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (found.length >= 400) return
        if (entry.name.startsWith('.')) continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) {
          if (skip.has(entry.name)) continue
          await walk(path)
          continue
        }
        if (entry.isFile() && /\.tex$/i.test(entry.name)) found.push(path)
      }
    }
    await walk(workspace)
    return found
  }

  async function resolveProject(absolute: string, workspace: string) {
    const source = await readFile(absolute, 'utf8').catch(() => undefined)
    if (source === undefined) throw new DocumentError('latex/not-found', `No readable file at ${absolute}.`)

    const declaredRoot = readMagicComment(source, 'root')
    let root = absolute
    if (declaredRoot !== undefined) {
      root = join(dirname(absolute), declaredRoot)
    } else if (!ROOT_INDICATOR.test(source)) {
      // The file is a chapter, so find the document that pulls it in — the same
      // third step LaTeX Workshop takes after the magic comment and the self check.
      const discovered = await findRootByInclusion(absolute, workspace)
      if (discovered === undefined) {
        throw new DocumentError(
          'latex/no-root',
          `No \\documentclass in ${basename(absolute)} and no document in this workspace includes it. Add "% !TEX root = main.tex" so the preview compiles the right document.`,
        )
      }
      root = discovered
    }

    const program = (readMagicComment(source, 'program') ?? 'pdflatex').toLowerCase()
    const engine = program.startsWith('xe')
      ? '-xelatex'
      : program.startsWith('lua')
        ? '-lualatex'
        : program.startsWith('tex')
          ? '-latex'
          : '-pdf'
    return { root, engine, program }
  }
  return resolveProject
}
