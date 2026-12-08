import { createHash } from 'node:crypto'
import { constants, createReadStream, type Stats } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { DocumentError } from '../lib/errors.js'
import { parseSynctex, resolveSynctex } from '../providers/synctex.js'
import type { QueryPoint, Target } from '../providers/types.js'
import type { PdfSourceLink } from '../shared/document.js'

const maxIndexBytes = 32 * 1024 * 1024
const maxExpandedIndexBytes = 128 * 1024 * 1024
const texSource = /\.(?:tex|ltx)$/i
const texInput = /\.(?:tex|ltx|sty|cls|clo|def|bbl)$/i

function within(root: string, path: string) {
  const remainder = relative(root, path)
  return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder)
}

function digest(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

function stamp(info: Stats) {
  return [info.mtimeMs, info.ctimeMs, info.size, info.ino].join(':')
}

function staleSourceLink() {
  return new DocumentError(
    'pdf/source-link-stale',
    'The PDF, SyncTeX index, or LaTeX sources changed. Refresh the preview or rebuild the pair and link it again.',
  )
}

async function readIndex(pdf: string, scope: string) {
  const stem = pdf.slice(0, -extname(pdf).length)
  for (const path of [`${stem}.synctex.gz`, `${stem}.synctex`]) {
    const index = await realpath(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (index === undefined) continue
    if (!within(scope, index)) break
    const file = await open(index, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size < 1 || info.size > maxIndexBytes) break
      const bytes = Buffer.alloc(info.size)
      const { bytesRead } = await file.read({ buffer: bytes, length: bytes.length, position: 0 })
      if (bytesRead !== info.size || stamp(await file.stat()) !== stamp(info)) throw staleSourceLink()
      return { index, bytes, info }
    } finally {
      await file.close()
    }
  }
  throw new DocumentError(
    'pdf/source-index-unavailable',
    'No readable SyncTeX index was found beside the PDF.',
  )
}

/** A candidate for this exact PDF and index, limited to readable project inputs. */
export async function inspectPdfSourceLink({
  absolute,
  workspace,
  pdfDigest,
  pageCount,
}: Target & { pdfDigest: string; pageCount: number }) {
  const pdf = await realpath(absolute)
  const directory = dirname(pdf)
  const workspaceRoot = await realpath(workspace)
  const scope = within(workspaceRoot, pdf) ? workspaceRoot : directory
  const pdfInfo = await stat(pdf)
  const { index, bytes, info: indexInfo } = await readIndex(pdf, scope)
  const parsed = (() => {
    try {
      return parseSynctex(bytes, maxExpandedIndexBytes)
    } catch {
      throw new DocumentError('pdf/source-index-invalid', 'The SyncTeX index could not be read.')
    }
  })()
  const mainInput = parsed.inputs.get(1)
  if (
    parsed.format !== 'pdf' ||
    !parsed.version ||
    !parsed.complete ||
    parsed.pages.size !== pageCount ||
    [...parsed.pages.keys()].some((page) => !Number.isSafeInteger(page) || page < 1 || page > pageCount) ||
    !mainInput ||
    !texSource.test(mainInput)
  ) {
    throw new DocumentError(
      'pdf/source-index-invalid',
      'The SyncTeX index does not describe this PDF and a LaTeX entry file.',
    )
  }

  const sources = new Map<string, string>()
  const stamps = new Map([
    [pdf, stamp(pdfInfo)],
    [index, stamp(indexInfo)],
  ])
  const newestInput = Math.min(pdfInfo.mtimeMs, indexInfo.mtimeMs)
  for (const name of new Set(parsed.inputs.values())) {
    if (!texInput.test(name)) continue
    const path = resolve(directory, name)
    const file = await realpath(path).catch(() => undefined)
    if (!file) {
      if (within(scope, path)) throw staleSourceLink()
      continue
    }
    if (!within(scope, file) || !texInput.test(file)) continue
    const info = await stat(file)
    if (!info.isFile() || info.mtimeMs > newestInput) throw staleSourceLink()
    stamps.set(file, stamp(info))
    if (texSource.test(file)) sources.set(name, file)
  }
  const source = sources.get(mainInput)
  if (source === undefined) {
    throw new DocumentError(
      'pdf/source-index-unavailable',
      'The LaTeX entry file is unavailable in the PDF workspace.',
    )
  }

  const pdfHash = createHash('sha256')
  for await (const chunk of createReadStream(pdf)) pdfHash.update(chunk)
  if (pdfHash.digest('hex') !== pdfDigest) throw staleSourceLink()

  async function isCurrent() {
    for (const [path, expected] of stamps) {
      const info = await stat(path).catch(() => undefined)
      if (!info?.isFile() || stamp(info) !== expected) return false
    }
    return true
  }

  const link: PdfSourceLink = {
    id: digest(JSON.stringify([pdfDigest, digest(bytes), [...stamps]])),
    kind: 'synctex',
    source,
  }
  return {
    link,
    isCurrent,
    resolve: (queries: QueryPoint[][]) => resolveSynctex(parsed, queries, (file) => sources.get(file)),
  }
}
