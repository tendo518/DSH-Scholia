import { fileVersion } from './cache.js'
import type { CachedBuild, DocumentProvider, ProviderOptions } from './types.js'
import { stat } from 'node:fs/promises'
import { countPdfPages } from './pdf-pages.js'

/**
 * Create the provider for a plain `.pdf`.
 * @param options - shared provider options.
 * @returns the provider object the Host registers.
 */
export function createPdfProvider(options: Pick<ProviderOptions, 'errorClass'>): DocumentProvider {
  const { errorClass: DocumentError } = options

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

    /** Drop caches so a reloaded Host does not hold stale files. */
    dispose() {
      builds.clear()
    },
  }
}
