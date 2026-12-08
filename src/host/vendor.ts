import { readFile } from 'node:fs/promises'
import { routes } from '../shared/document.js'
import type { Handler } from './context.js'

const assets = new Map([
  ['pdf.min.mjs', 'pdfjs'],
  ['pdf.worker.min.mjs', 'pdfjs'],
  ['pdf_viewer.mjs', 'pdfjs'],
])

/** Serve one vendored file from this package. */
export const handleVendor: Handler = async (req, res) => {
  const name = (req.url ?? '').split('?')[0].slice(routes.vendor.length + 1)
  const directory = assets.get(name)
  if (!directory) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  try {
    const bytes = await readFile(new URL(`../../vendor/${directory}/${name}`, import.meta.url))
    res.writeHead(200, {
      'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8',
      'content-length': String(bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
    })
    res.end(bytes)
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(String(error instanceof Error ? error.message : error))
  }
}
