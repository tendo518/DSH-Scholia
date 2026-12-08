import { readFile } from 'node:fs/promises'
import { run } from '../lib/process.js'

/**
 * Count the pages of a PDF.
 *
 * Ghostscript walks the real page tree, including the compressed object streams
 * that a textual scan cannot see, so it answers first and the regex only covers
 * the case where `gs` is missing.
 * @param absolute - the PDF path.
 * @returns the page count, or 0 when the file cannot be read.
 */
export async function countPdfPages(absolute: string) {
  const result = await run(
    'gs',
    [
      '-q',
      '-dNODISPLAY',
      '-dBATCH',
      '-dSAFER',
      `--permit-file-read=${absolute}`,
      `-sFile=${absolute}`,
      '-c',
      'File (r) file runpdfbegin pdfpagecount = quit',
    ],
    { timeoutMs: 30_000 },
  )
  const parsed = Number.parseInt(String(result.stdout).trim().split('\n').pop() ?? '', 10)
  if (Number.isInteger(parsed) && parsed > 0) return parsed

  return scanPdfPages(absolute).catch(() => 0)
}

/** Count uncompressed page objects by matching the complete PDF name `/Page`. */
export async function scanPdfPages(absolute: string) {
  const text = await readFile(absolute, 'latin1')
  return text.match(/\/Type\s*\/Page(?=[\s/<>\[\]()%]|$)/g)?.length ?? 0
}
