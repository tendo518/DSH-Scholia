import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { check, createContext, equal, repoRoot } from './helpers.mts'

export const name = 'transport: vendored assets, RPC framing and host disposal'

export async function run() {
  const host = await createContext()
  const route = host.plain.get('/dsh-scholia/vendor')!
  for (const asset of ['pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs', 'pdfjs/pdf_viewer.mjs']) {
    const url = `/dsh-scholia/vendor/${asset.split('/')[1]}?v=test`
    let status: number | undefined
    let data: Buffer | undefined
    await route.handler(
      { url, method: 'GET' } as IncomingMessage,
      {
        writeHead: (value: number) => {
          status = value
        },
        end: (body: Buffer) => {
          data = body
        },
      } as unknown as ServerResponse,
    )
    equal(status, 200, `GET ${url}`)
    check(data?.equals(await readFile(join(repoRoot, 'vendor', asset))), `asset bytes for ${asset}`)
  }
  const fetchBuild = host.rpc.get('/api/typst.build')!
  const response = await fetchBuild(
    new Request('http://localhost/api/typst.build', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: 'frame-1',
        payload: { file: 'examples/demo.typ' },
      }),
    }),
  )
  const reply = await response.json()
  equal(
    [reply.type, reply.rpcId, reply.result.ok],
    ['server-response', 'frame-1', true],
    'compatible RPC response',
  )
  const path = reply.result.value.pdfPath
  await host.dispose()
  check((await readFile(path)).subarray(0, 5).toString() === '%PDF-', 'unload preserves generated documents')
}
