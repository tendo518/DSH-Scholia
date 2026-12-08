import { countPdfPages } from './pdf-pages.js'
import { rasterize } from './rasterize.js'
import type { ProviderOptions, CompiledBuild, DocumentProvider } from './types.js'
import { fileVersion, sourcesMatch } from './cache.js'
import { createProjectResolver } from './latex-project.js'
import { parseSynctex } from './synctex.js'
import { synctexLocator } from './source-locator.js'
import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { shortHash } from '../lib/hash.js'
import { createRenderDirectory, PROJECT_DIR } from '../lib/paths.js'
import { renderPages } from '../lib/pages.js'
import { run } from '../lib/process.js'

/** Suffix every build of this provider writes under the workspace. */
export const BUILD_DIR = join(PROJECT_DIR, 'latex')

/** One `file:line: message` report from a `-file-line-error` build. */
const FILE_LINE_ERROR = /^(.+?):(\d+):\s*(.+)$/
/** A classic TeX error report. */
const BANG_ERROR = /^!\s*(.+)$/
/** A LaTeX warning, with the file it belongs to. */
const LATEX_WARNING = /^(?:LaTeX|Package)\s+\S+\s+Warning:\s*(.+)$/

/**
 * Turn latexmk output into bounded structured diagnostics.
 * @param text - combined stdout and stderr.
 * @returns at most 40 diagnostics.
 */
export function parseLatexDiagnostics(text: string) {
  const diagnostics = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0) continue
    const fileLine = FILE_LINE_ERROR.exec(line)
    if (fileLine !== null && /\.(tex|sty|cls|bib)$/i.test(fileLine[1])) {
      diagnostics.push({
        severity: 'error',
        message: fileLine[3].slice(0, 500),
        file: fileLine[1],
        line: Number(fileLine[2]),
      })
    } else if (BANG_ERROR.test(line)) {
      diagnostics.push({
        severity: 'error',
        message: BANG_ERROR.exec(line)![1].slice(0, 500),
      })
    } else if (LATEX_WARNING.test(line)) {
      diagnostics.push({
        severity: 'warning',
        message: LATEX_WARNING.exec(line)![1].slice(0, 500),
      })
    }
    if (diagnostics.length >= 40) break
  }
  return diagnostics
}

export function createLatexProvider(options: ProviderOptions): DocumentProvider {
  const { errorClass: DocumentError, config = {}, maxPpi = 400, resolveExecutable } = options

  /** Warm builds, keyed by absolute root path. */
  const builds = new Map<string, CompiledBuild & { synctexDir: string }>()
  const resolveProject = createProjectResolver(DocumentError)
  /** Resolved tool path, memoized after the first successful run. */
  let latexmkPath: string | undefined

  const settings = {
    latexmkPath: typeof config.latexmkPath === 'string' ? config.latexmkPath : undefined,
  }

  /**
   * Resolve one executable once.
   * @param name - the tool to run.
   * @returns its path, or undefined when it cannot be found.
   */
  async function tool(name: string) {
    const resolved = await resolveExecutable(name)
    const probe = await run(resolved, ['--version'], { timeoutMs: 15_000 })
    if (probe.spawnError !== undefined) return undefined
    return resolved
  }

  async function latexmk() {
    if (latexmkPath === undefined) latexmkPath = settings.latexmkPath ?? (await tool('latexmk'))
    if (latexmkPath === undefined) {
      throw new DocumentError(
        'latex/compiler-missing',
        'latexmk could not be run. Install TeX Live (or set latexmkPath in the plugin row config).',
      )
    }
    return latexmkPath
  }

  /**
   * The source files a build actually read, with their stamps.
   *
   * The root file's mtime is not enough: this project is split across `\input`
   * files, and editing a section leaves the root untouched. The synctex index knows
   * exactly which files TeX opened, so it is the authority here.
   * @param synctexPath - the index written next to the PDF.
   * @param workspace - the session workspace.
   * @returns one stamp per source file under the workspace.
   */
  async function sourceStamps(synctexPath: string, workspace: string, directory: string) {
    const raw = await readFile(synctexPath).catch(() => undefined)
    if (raw === undefined) return []
    const stamps = []
    const seen = new Set()
    let parsed
    try {
      parsed = parseSynctex(raw)
    } catch {
      return []
    }
    const scope = await realpath(workspace).catch(() => workspace)
    const project = await realpath(directory).catch(() => directory)
    for (const input of parsed.inputs.values()) {
      const path = resolve(directory, input)
      const real = await realpath(path).catch(() => path)
      if (seen.has(real)) continue
      const local = [scope, project].some((root) => {
        const path = relative(root, real)
        return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
      })
      if (!local) continue
      seen.add(real)
      const info = await stat(real).catch(() => undefined)
      if (!info?.isFile()) continue
      stamps.push({ path: real, version: fileVersion(info) })
    }
    return stamps
  }
  /**
   * Compile the root document behind one source file.
   * @param absolute - any file in the project.
   * @param workspace - the Session workspace root.
   * @returns the build record.
   */
  async function buildPdf(absolute: string, workspace: string, fresh = false) {
    const project = await resolveProject(absolute, workspace)
    const rootStat = await stat(project.root).catch(() => undefined)
    if (rootStat === undefined) {
      throw new DocumentError('latex/no-root', `The root document ${project.root} does not exist.`)
    }

    const warm = fresh ? undefined : builds.get(project.root)
    if (warm && warm.inputVersion === fileVersion(rootStat)) {
      const output = await stat(warm.pdfPath).catch(() => undefined)
      if (output !== undefined && fileVersion(output) === warm.version && (await sourcesMatch(warm)))
        return warm
    }

    const relativeRoot = relative(workspace, project.root)
    const inside = !relativeRoot.startsWith('..')
    const outRelative = join(BUILD_DIR, inside ? dirname(relativeRoot) : '', shortHash(project.root))
    const outPath = join(workspace, outRelative)
    await mkdir(outPath, { recursive: true })

    const result = await run(
      await latexmk(),
      [
        project.engine,
        '-synctex=1',
        '-interaction=nonstopmode',
        '-file-line-error',
        '-halt-on-error',
        `-outdir=${outPath}`,
        basename(project.root),
      ],
      { cwd: dirname(project.root), timeoutMs: 180_000 },
    )
    const diagnostics = parseLatexDiagnostics(`${result.stdout}\n${result.stderr}`)

    const pdfPath = join(outPath, `${basename(project.root, '.tex')}.pdf`)
    const written = await stat(pdfPath).catch(() => undefined)
    if (result.code !== 0 || !written?.size) {
      const first = diagnostics.find((entry) => entry.severity === 'error')
      throw new DocumentError(
        'latex/compile-failed',
        first === undefined
          ? `latexmk produced no PDF. ${`${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-4).join(' ')}`.trim()
          : `${first.message}${first.file === undefined ? '' : ` (${first.file}:${first.line})`}`,
        { diagnostics },
      )
    }

    const index = join(outPath, `${basename(project.root, '.tex')}.synctex.gz`)
    const build = {
      locator: await synctexLocator(index, project.root),
      absolute: project.root,
      pdfPath,
      pageCount: await countPdfPages(pdfPath),
      pdfRelative: join(outRelative, `${basename(project.root, '.tex')}.pdf`)
        .split(sep)
        .join('/'),
      version: fileVersion(written),
      bytes: written.size,
      compiler: `latexmk ${project.engine.replace(/^-/, '')}`,
      synctexDir: outPath,
      inputVersion: fileVersion(rootStat),
      sources: await sourceStamps(index, workspace, dirname(project.root)),
      diagnostics,
    }
    builds.set(project.root, build)
    return build
  }

  return {
    id: 'latex',
    /** Extensions this provider claims, without the leading dot. */
    extensions: ['tex'],
    compiler: 'latexmk',

    build: ({ absolute, workspace, fresh = false }) => buildPdf(absolute, workspace, fresh),

    /**
     * Answer whether a build is still current.
     * @param request - the opened file.
     * @returns the warm build when nothing moved.
     */
    async probe({ absolute, workspace }) {
      const project = await resolveProject(absolute, workspace).catch(() => undefined)
      if (project === undefined) return undefined
      const source = await stat(project.root).catch(() => undefined)
      const warm = builds.get(project.root)
      if (source === undefined || warm === undefined) return undefined
      if (warm.inputVersion !== fileVersion(source)) return undefined
      const output = await stat(warm.pdfPath).catch(() => undefined)
      if (output === undefined || fileVersion(output) !== warm.version) return undefined
      // A rebuild is needed when any file the last build read has changed, which is
      // the difference between "the root is unchanged" and "the document is".
      if (!(await sourcesMatch(warm))) return undefined
      return warm
    },

    /**
     * Render pages for the agent's inspection.
     * @param request - file, format, page selection and ppi.
     * @returns output paths, page count, and diagnostics.
     */
    async render({ absolute, workspace, format, pages, ppi }) {
      if (format === 'svg') {
        throw new DocumentError('latex/unsupported-format', 'LaTeX supports PNG pages or a complete PDF.')
      }
      const build = await buildPdf(absolute, workspace)
      const targetDir = await createRenderDirectory(workspace, 'latex', basename(build.absolute, '.tex'))

      if (format === 'pdf') {
        const target = join(targetDir, basename(build.pdfPath))
        await copyFile(build.pdfPath, target)
        return {
          outputs: [{ page: 0, path: target }],
          pageCount: build.pageCount,
          diagnostics: build.diagnostics,
          compiler: build.compiler,
        }
      }

      // Ghostscript is the rasteriser most TeX installations already ship with.
      const pageCount = build.pageCount
      const wanted = renderPages(pages, pageCount)
      const outputs = await rasterize(
        build.pdfPath,
        targetDir,
        wanted,
        Math.min(maxPpi, Math.max(40, ppi)),
        'latex',
      )
      return { outputs, pageCount, diagnostics: build.diagnostics, compiler: build.compiler }
    },

    /** Drop caches so a reloaded Host does not hold stale files. */
    dispose() {
      builds.clear()
    },
  }
}
