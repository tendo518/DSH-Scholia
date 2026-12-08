import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { DocumentError } from '../lib/errors.js'
import { run } from '../lib/process.js'
import { ensureOutputDirectory, projectPath } from '../lib/paths.js'
import type { Target } from '../providers/types.js'
import { createTypstProvider } from '../providers/typst.js'
import { createLatexProvider } from '../providers/latex.js'
import { createPdfProvider } from '../providers/pdf.js'
import type { Config, DocumentProvider } from '../providers/types.js'
import { type Body, type HostContext } from './context.js'
import type { PreviewBuild } from '../shared/document.js'
import { createSourceLocations } from './source-locations.js'

export function createDocuments(ctx: HostContext, config: Config) {
  const reviewOnDemandImages = config.reviewOnDemandImages ?? config.reviewImagePolicy !== 'off'
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
  const reviewPdfPath = ({ absolute, workspace }: Target, version: string) =>
    projectPath(workspace, 'review', digest(absolute), `${digest(version)}.pdf`)

  async function saveReviewPdf(target: Target, version: string, bytes: Buffer) {
    const saved = reviewPdfPath(target, version)
    if ((await stat(saved).catch(() => undefined))?.isFile()) return saved
    await ensureOutputDirectory(target.workspace, dirname(saved))
    const temporary = `${saved}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, bytes, { flag: 'wx' })
      await rename(temporary, saved)
    } finally {
      await rm(temporary, { force: true })
    }
    return saved
  }

  /**
   * Resolve a tool name through the Session shell environment when available.
   * @param name - the executable name.
   * @returns the resolved path, or the bare name when nothing better is known.
   */
  async function resolveExecutable(name: string) {
    const subprocess = typeof ctx.get === 'function' ? ctx.get('subprocess') : undefined
    if (subprocess && typeof subprocess.resolveExecutable === 'function') {
      try {
        return await subprocess.resolveExecutable(name)
      } catch {
        // Fall through to the login-shell probe.
      }
    }
    try {
      const probe = await run('/bin/sh', ['-lc', 'command -v "$1"', 'sh', name], { timeoutMs: 5000 })
      const found = probe.stdout.trim().split('\n')[0]
      if (probe.code === 0 && found) return found
    } catch {
      // Fall through to the bare name; the spawn error stays visible downstream.
    }
    return name
  }

  const pdfProvider = createPdfProvider({ errorClass: DocumentError })
  /** Document providers, in registration order. */
  const providerList: DocumentProvider[] = [
    createTypstProvider({ errorClass: DocumentError, config, resolveExecutable }),
    createLatexProvider({ errorClass: DocumentError, config, resolveExecutable }),
    pdfProvider,
  ]
  /** The same providers, keyed by the extension they claim. */
  const providers = new Map(
    providerList.flatMap((provider) =>
      provider.extensions.map((extension) => [extension, provider] as const),
    ),
  )

  /**
   * Find the provider that can compile this file.
   * @param absolute - absolute path of the entry file.
   * @returns the provider, or undefined when no format claims the extension.
   */
  function providerFor(absolute: string) {
    const extension = /\.([^./\\]+)$/.exec(absolute)?.[1]?.toLowerCase()
    return extension === undefined ? undefined : providers.get(extension)
  }

  /**
   * Name the formats this plugin can preview.
   * @returns extensions without their dots.
   */
  function supportedExtensions() {
    return [...providers.keys()]
  }

  /**
   * Resolve the working directory of one Session.
   * @param sessionId - the Session id.
   * @returns its workspace root, or the Host default directory.
   */
  function workspaceOf(sessionId: unknown) {
    try {
      if (typeof sessionId === 'string' && sessionId.length > 0) {
        const agent = ctx.agents.get(sessionId)
        if (agent) return ctx.workingDirectory.get(agent.session)
      }
      return ctx.workingDirectory.defaultDirectory
    } catch {
      // An inactive or unavailable Session service still resolves against the
      // Host default directory, so a preview keeps working across a reload.
      try {
        return ctx.workingDirectory.defaultDirectory
      } catch {
        return process.cwd()
      }
    }
  }

  /** Match the workspace root used by DSH's file resource provider, even for a cold Session. */
  async function fileWorkspaceOf(sessionId: unknown) {
    const sessions = ctx.get?.('sessions')
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !sessions) return undefined
    const header =
      sessions.get(sessionId)?.header ?? (await ctx.get?.('sessionPersistence')?.stat(sessionId))?.header
    if (!header)
      throw new DocumentError(
        'typst/unknown-workspace',
        'The document’s workspace session is unavailable. Reopen the file from its workspace.',
      )
    return header.cwd ?? ctx.get?.('sandboxPolicy')?.workspaceRoot ?? ctx.workingDirectory.defaultDirectory
  }

  /** Resolve a tool path from its live working directory or a preview path from its resource workspace. */
  async function resolveTarget(sessionId: unknown, path: unknown, resource = false) {
    if (typeof path !== 'string' || path.length === 0) {
      throw new DocumentError('typst/invalid-path', 'A file path is required.')
    }
    const fileWorkspace = resource ? await fileWorkspaceOf(sessionId) : undefined
    const cwd = fileWorkspace ?? workspaceOf(sessionId)
    const header = typeof sessionId === 'string' ? ctx.get?.('sessions')?.get(sessionId)?.header : undefined
    const workspace = fileWorkspace ?? header?.cwd ?? cwd
    const candidates = [resolve(cwd, path)]
    if (!isAbsolute(path) && fileWorkspace === undefined) {
      const fallback = resolve(ctx.workingDirectory.defaultDirectory, path)
      if (!candidates.includes(fallback)) candidates.push(fallback)
    }
    for (const candidate of candidates) {
      if (providerFor(candidate) === undefined) {
        throw new DocumentError(
          'typst/unsupported-file',
          `Only ${supportedExtensions()
            .map((extension) => `.${extension}`)
            .join(' or ')} files are previewed; received "${basename(candidate)}".`,
        )
      }
      try {
        const entry = await stat(candidate)
        if (entry.isFile()) return { absolute: candidate, workspace }
      } catch {
        // Try the next candidate before reporting the miss.
      }
    }
    throw new DocumentError('typst/not-found', `No readable document. Tried: ${candidates.join(', ')}`)
  }
  const locations = createSourceLocations({
    resolveTarget: (sessionId, file) => resolveTarget(sessionId, file, true),
    providerFor,
    pdfProvider,
    workspaceOf,
  })

  async function changesFor(body: Body) {
    try {
      const target = await resolveTarget(body.sessionId, body.file, true)
      const current = await providerFor(target.absolute)?.probe(target)
      return { changed: current === undefined || current.version !== body.version }
    } catch (error) {
      if (error instanceof DocumentError && error.code === 'typst/not-found') return { changed: true }
      throw error
    }
  }

  /** Publish bytes and the metadata for the same loaded artifact. */
  async function buildFor(body: Body): Promise<PreviewBuild> {
    const target = await resolveTarget(body.sessionId, body.file, true)
    const provider = providerFor(target.absolute)!
    const { locator, pdfPath, pdfRelative, version, pageCount, compiler, diagnostics } = await provider.build(
      {
        ...target,
        fresh: body.fresh === true,
      },
    )
    const pdf = await readFile(pdfPath)
    if ((await provider.probe(target))?.version !== version) {
      throw new DocumentError(
        'preview/changed-during-load',
        'The document changed while preparing the PDF. Try again.',
      )
    }
    const retainedPdfPath = reviewOnDemandImages
      ? await saveReviewPdf(target, version, pdf).catch(() => undefined)
      : undefined
    return {
      file: target.absolute,
      pdfPath,
      pdfRelative,
      version,
      bytes: pdf.length,
      pageCount,
      compiler,
      sourceMap: locator?.kind,
      diagnostics,
      retainedPdfPath,
      pdfBase64: pdf.toString('base64'),
      ...(provider === pdfProvider ? { pdfDigest: digest(pdf) } : {}),
      reviewConfig: {
        reviewPreset: config.reviewPreset,
        reviewOnDemandImages: retainedPdfPath !== undefined,
        reviewTemplate: config.reviewTemplate,
        annotationTemplate: config.annotationTemplate,
      },
    }
  }
  return {
    resolveTarget,
    resourceWorkspaceOf: async (sessionId: unknown) =>
      (await fileWorkspaceOf(sessionId)) ?? workspaceOf(sessionId),
    reviewOnDemandImages,
    reviewPdfPath,
    buildFor,
    changesFor,
    ...locations,
    dispose: () => providerList.forEach((provider) => provider.dispose()),
  }
}
export type Documents = ReturnType<typeof createDocuments>
