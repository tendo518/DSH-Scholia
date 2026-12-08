import type { Diagnostic } from '../shared/document.js'
import type { ProviderOptions, CompiledBuild, DocumentProvider } from './types.js'
import { fileVersion, sourcesMatch } from './cache.js'
import { scanPdfPages } from './pdf-pages.js'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import { shortHash } from '../lib/hash.js'
import { createRenderDirectory, PROJECT_DIR } from '../lib/paths.js'
import { renderPages } from '../lib/pages.js'
import { run } from '../lib/process.js'
import { tinymistLocator } from './source-locator.js'

/** Suffix every build of this provider writes under the workspace. */
export const BUILD_DIR = join(PROJECT_DIR, 'typst')

/** One diagnostic lifted from a compiler's human-readable report. */
const SEVERITY_LINE = /^(error|warning|info|hint)(?:\[([^\]]*)\])?:\s*(.*)$/
const LOCATION_LINE = /[┌╭├└]─?\s*([^\s:]+):(\d+):(\d+)/

/**
 * Turn tinymist/typst stderr into bounded structured diagnostics.
 * @param text - the compiler's stderr.
 * @returns at most 40 diagnostics.
 */
export function parseDiagnostics(text: string) {
  const diagnostics = []
  let current: Diagnostic | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd()
    const severity = SEVERITY_LINE.exec(line.trim())
    if (severity) {
      current = {
        severity: severity[1],
        message: (severity[3] ?? '').slice(0, 500),
      }
      if (severity[2] !== undefined) current.code = severity[2]
      diagnostics.push(current)
      if (diagnostics.length >= 40) break
      continue
    }
    if (current && current.file === undefined) {
      const location = LOCATION_LINE.exec(line)
      if (location) {
        current.file = location[1]
        current.line = Number(location[2])
        current.column = Number(location[3])
      }
    }
  }
  return diagnostics
}

/**
 * Create the Typst provider.
 * @param options - error class, plugin config, build and cache roots, and the
 *   Host's executable resolver (the Host owns the Session shell environment).
 * @returns the provider the Host registers for `.typ` files.
 */
export function createTypstProvider(options: ProviderOptions): DocumentProvider {
  const { errorClass: DocumentError, config = {}, maxPpi = 400, resolveExecutable } = options

  /** Warm builds, keyed by absolute source path. */
  const builds = new Map<string, CompiledBuild>()
  /** Resolved compiler probe, memoized after the first successful spawn. */
  let compilerProbe: { path: string; tinymist: boolean } | undefined

  const settings = {
    tinymistPath: typeof config.tinymistPath === 'string' ? config.tinymistPath : undefined,
    typstPath: typeof config.typstPath === 'string' ? config.typstPath : undefined,
  }

  /**
   * Pick a compiler, preferring tinymist and falling back to the typst CLI.
   * @returns the compiler path and whether it is tinymist.
   */
  async function resolveCompiler() {
    if (compilerProbe !== undefined) return compilerProbe
    const candidates = [
      { path: settings.tinymistPath ?? (await resolveExecutable('tinymist')), tinymist: true },
      { path: settings.typstPath ?? (await resolveExecutable('typst')), tinymist: false },
    ]
    for (const candidate of candidates) {
      const probe = await run(candidate.path, ['--version'], { timeoutMs: 15_000 })
      if (probe.spawnError === undefined && probe.code === 0) {
        compilerProbe = candidate
        return candidate
      }
    }
    throw new DocumentError(
      'typst/compiler-missing',
      'Neither tinymist nor typst could be run. Install tinymist (recommended) or set typstPath/tinymistPath in the plugin row config.',
    )
  }

  /**
   * Compute the compiler invocation for one entry file.
   * @param absolute - absolute path of the entry file.
   * @param workspace - the Session workspace root.
   * @returns working directory, relative input, and the optional Typst root.
   */
  async function invocationFor(absolute: string, workspace: string) {
    const realEntry = await realpath(absolute).catch(() => absolute)
    const realWorkspace = await realpath(workspace).catch(() => workspace)
    const inside = realEntry === realWorkspace || realEntry.startsWith(`${realWorkspace}${sep}`)
    return inside
      ? {
          cwd: realWorkspace,
          input: relative(realWorkspace, realEntry).split(sep).join('/'),
          root: realWorkspace,
          inside,
        }
      : { cwd: dirname(realEntry), input: basename(realEntry), root: undefined, inside }
  }

  /**
   * Compile one source to a PDF inside the workspace.
   *
   * The output path mirrors the source's workspace-relative path so two files
   * with the same name never collide, and stays stable across builds so the
   * reader keeps one tab per document.
   * @param absolute - absolute path of the entry file.
   * @param workspace - the Session workspace root.
   * @returns the published PDF, its workspace-relative path, and diagnostics.
   */
  /**
   * The source files a document pulls in, with their stamps.
   *
   * Typst resolves `#include` and `#import` itself, so the entry file's mtime says
   * nothing about the rest of the project. This follows the same directives the
   * compiler does, far enough to cover a real document.
   * @param entry - absolute path of the entry file.
   * @returns one stamp per reachable source file.
   */
  async function sourceStamps(entry: string) {
    const stamps = []
    const seen = new Set()
    const queue = [{ path: entry, depth: 0 }]
    while (queue.length > 0) {
      const current = queue.shift()!
      if (seen.has(current.path) || current.depth > 4) continue
      seen.add(current.path)
      const info = await stat(current.path).catch(() => undefined)
      if (info === undefined) continue
      stamps.push({ path: current.path, version: fileVersion(info) })
      const text = await readFile(current.path, 'utf8').catch(() => '')
      for (const match of text.matchAll(/#(?:include|import)\s+"([^"]+\.typ)"/g)) {
        queue.push({ path: resolve(dirname(current.path), match[1]), depth: current.depth + 1 })
      }
    }
    return stamps
  }

  async function buildPdf(absolute: string, workspace: string, fresh = false) {
    let sourceStat
    try {
      sourceStat = await stat(absolute)
    } catch {
      throw new DocumentError('typst/not-found', `No readable file at ${absolute}.`)
    }
    if (!sourceStat.isFile()) throw new DocumentError('typst/not-found', `${absolute} is not a regular file.`)

    const warm = fresh ? undefined : builds.get(absolute)
    if (warm && warm.inputVersion === fileVersion(sourceStat)) {
      const output = await stat(warm.pdfPath).catch(() => undefined)
      if (output !== undefined && fileVersion(output) === warm.version && (await sourcesMatch(warm)))
        return warm
    }

    const compiler = await resolveCompiler()
    const { cwd, input, root, inside } = await invocationFor(absolute, workspace)
    const sourceRelative = relative(workspace, absolute)
    const insideWorkspace = inside && !sourceRelative.startsWith('..')
    const outRelative = join(
      BUILD_DIR,
      insideWorkspace
        ? sourceRelative.replace(/\.typ$/i, '.pdf')
        : `${basename(absolute, '.typ')}-${shortHash(absolute)}.pdf`,
    )
    const outPath = join(workspace, outRelative)
    await mkdir(dirname(outPath), { recursive: true })

    const args = ['compile', '--format', 'pdf']
    if (root !== undefined && compiler.tinymist) args.push('--root', root)
    args.push(input, outPath)

    const sources = await sourceStamps(absolute)
    const result = await run(compiler.path, args, { cwd })
    const diagnostics = parseDiagnostics(result.stderr)
    const written = await stat(outPath).catch(() => undefined)
    if (result.code !== 0 || !written?.size) {
      const first = diagnostics.find((entry) => entry.severity === 'error')
      throw new DocumentError(
        'typst/compile-failed',
        first === undefined
          ? `Compilation produced no PDF. ${result.stderr.trim().split('\n').slice(0, 4).join(' ')}`.trim()
          : `${first.message}${first.file === undefined ? '' : ` (${first.file}:${first.line}:${first.column})`}`,
        { diagnostics },
      )
    }

    // Typst writes a classic cross-reference table, so page objects stay
    // uncompressed and a scan for their type marker counts pages reliably.
    const pageCount = await scanPdfPages(outPath).catch(() => 0)

    const build = {
      absolute,
      pdfPath: outPath,
      pageCount,
      pdfRelative: outRelative.split(sep).join('/'),
      version: fileVersion(written),
      bytes: written.size,
      locator: compiler.tinymist
        ? tinymistLocator({ tinymistPath: compiler.path, cwd, root, entry: input })
        : undefined,
      compiler: compiler.tinymist ? 'tinymist' : 'typst',
      inputVersion: fileVersion(sourceStat),
      sources,
      diagnostics,
    }
    builds.set(absolute, build)
    return build
  }

  return {
    id: 'typst',
    /** Extensions this provider claims, without the leading dot. */
    extensions: ['typ'],
    /** Why a build may be unavailable, for the Host to report. */
    compiler: 'typst',

    /**
     * Compile a source file.
     * @param request - absolute path and workspace root.
     * @returns the build record.
     */
    build: ({ absolute, workspace, fresh = false }) => buildPdf(absolute, workspace, fresh),

    /**
     * Answer whether a build is still current, without re-encoding the PDF.
     * @param request - absolute path.
     * @returns the warm build when the source has not moved.
     */
    async probe({ absolute }) {
      const source = await stat(absolute).catch(() => undefined)
      const warm = builds.get(absolute)
      if (source === undefined || warm === undefined) return undefined
      if (warm.inputVersion !== fileVersion(source)) return undefined
      // The output can vanish under a warm entry — a cleaned workspace, another
      // process. Reporting it as current would serve a path that no longer exists.
      const output = await stat(warm.pdfPath).catch(() => undefined)
      if (output === undefined || fileVersion(output) !== warm.version) return undefined
      if (!(await sourcesMatch(warm))) return undefined
      return warm
    },

    /**
     * Render a document for the agent's inspection.
     * @param request - absolute path, workspace, format, page selection and ppi.
     * @returns output paths, page count, and diagnostics.
     */
    async render({ absolute, workspace, format, pages, ppi }) {
      const compiler = await resolveCompiler()
      const { cwd, input, root } = await invocationFor(absolute, workspace)
      const stem = basename(absolute, '.typ')
      const targetDir = await createRenderDirectory(workspace, 'typst', stem)
      const pdfPath = join(targetDir, `${stem}.pdf`)
      const options = root !== undefined && compiler.tinymist ? ['--root', root] : []
      const result = await run(compiler.path, ['compile', '--format', 'pdf', ...options, input, pdfPath], {
        cwd,
      })
      const diagnostics = parseDiagnostics(result.stderr)
      const pdf = await stat(pdfPath).catch(() => undefined)
      const pageCount = pdf?.size ? await scanPdfPages(pdfPath) : 0
      if (result.code !== 0 || !pageCount) {
        const error = diagnostics.find((entry) => entry.severity === 'error')
        const where = error?.file ? ` (${error.file}:${error.line}:${error.column})` : ''
        const message = error ? `${error.message}${where}` : result.stderr.trim().slice(0, 1000)
        throw new DocumentError('typst/compile-failed', message || 'Compilation produced no readable PDF.', {
          diagnostics,
        })
      }
      const report = { pageCount, diagnostics, compiler: compiler.tinymist ? 'tinymist' : 'typst' }
      const pdfResult = { ...report, outputs: [{ page: 0, path: pdfPath }] }
      if (format === 'pdf') return pdfResult

      const selected = renderPages(pages, pageCount)
      const density = format === 'png' ? ['--ppi', String(Math.min(maxPpi, Math.max(40, ppi)))] : []
      const pageArgs = ['--pages', selected.join(',')]
      const rendered = await run(
        compiler.path,
        [
          'compile',
          '--format',
          format,
          ...options,
          ...density,
          ...pageArgs,
          input,
          join(targetDir, `page-{p}.${format}`),
        ],
        { cwd },
      )
      const outputs = selected.map((page) => ({ page, path: join(targetDir, `page-${page}.${format}`) }))
      const files = await Promise.all(outputs.map(({ path }) => stat(path).catch(() => undefined)))
      if (rendered.code !== 0 || files.some((file) => !file?.size)) {
        return {
          ...pdfResult,
          notice: `Could not render the requested ${format.toUpperCase()} pages. Returned the full PDF.`,
        }
      }
      return { ...report, outputs }
    },

    /** Drop caches so a reloaded Host does not hold stale files. */
    dispose() {
      builds.clear()
    },
  }
}
