import { fileVersion } from './cache.js'
import { rasterize } from './rasterize.js'
import type { CachedBuild, DocumentProvider, ProviderOptions } from './types.js'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'

import { renderPages } from '../lib/pages.js'
import { createRenderDirectory } from '../lib/paths.js'
import { countPdfPages } from './pdf-pages.js'

/**
 * Create the provider for a plain `.pdf`.
 * @param options - shared provider options.
 * @returns the provider object the Host registers.
 */
export function createPdfProvider(options: Pick<ProviderOptions, 'errorClass' | 'maxPpi'>): DocumentProvider {
  const { errorClass: DocumentError, maxPpi = 400 } = options

  const builds = new Map<string, CachedBuild>()

  return {
    extensions: ['pdf'],

    /**
     * Report the build for a document when nothing about it changed.
     * @param absolute - the PDF path.
     * @returns the cached build, or undefined.
     */
    async probe({ absolute }) {
      const info = await stat(absolute).catch(() => undefined)
      const warm = builds.get(absolute)
      return info?.isFile() && warm?.version === fileVersion(info) ? warm : undefined
    },

    /**
     * Read the file. A PDF needs no compiling, so "building" means reading it.
     * @param absolute - the PDF path.
     * @returns the build the preview draws.
     */
    async build({ absolute, fresh = false }) {
      const info = await stat(absolute).catch(() => undefined)
      if (!info?.isFile()) {
        throw new DocumentError('pdf/not-found', `No readable PDF at ${absolute}.`)
      }
      const version = fileVersion(info)
      const warm = fresh ? undefined : builds.get(absolute)
      if (warm?.version === version) return warm

      const pageCount = await countPdfPages(absolute)
      if (!(pageCount > 0)) {
        throw new DocumentError('pdf/unreadable', 'This file could not be read as a PDF, or it has no pages.')
      }

      const built = {
        pdfPath: absolute,
        pageCount,
        // No compiler ran, and saying otherwise would invent a toolchain.
        compiler: 'none',
        bytes: info.size,
        inputVersion: version,
        version,
        diagnostics: [],
      }
      builds.set(absolute, built)
      return built
    },

    /**
     * Rasterise pages for the agent's render tool.
     * @param options - absolute path, workspace, format, pages, ppi.
     * @returns the written outputs and the page count.
     */
    async render({ absolute, workspace, format, pages, ppi }) {
      const build = await this.build({ absolute, workspace })

      if (format === 'pdf') {
        return {
          outputs: [{ page: 0, path: build.pdfPath, bytes: build.bytes }],
          pageCount: build.pageCount,
          diagnostics: [],
          compiler: build.compiler,
        }
      }
      if (format !== 'png') {
        throw new DocumentError(
          'pdf/unsupported-format',
          'A PDF can only be rendered to png or handed back as pdf.',
        )
      }

      const wanted = renderPages(pages, build.pageCount)
      const targetDir = await createRenderDirectory(workspace, 'pdf', basename(absolute, '.pdf'))
      const outputs = await rasterize(
        build.pdfPath,
        targetDir,
        wanted,
        Math.min(maxPpi, Math.max(40, ppi)),
        'pdf',
      )
      return { outputs, pageCount: build.pageCount, diagnostics: [], compiler: build.compiler }
    },

    /** Drop caches so a reloaded Host does not hold stale files. */
    dispose() {
      builds.clear()
    },
  }
}
