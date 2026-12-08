import { DocumentError } from '../lib/errors.js'
import { routes } from '../shared/document.js'
import { handleVendor } from './vendor.js'
import {
  isRecord,
  type Body,
  type Disposer,
  type Handler,
  type HostContext,
  type Operation,
} from './context.js'

const MiB = 1024 * 1024
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function parseBody(text: string): Body {
  let value: unknown
  try {
    value = JSON.parse(text || '{}')
  } catch {
    throw new DocumentError('typst/bad-json', 'The request body is not JSON.')
  }
  if (!isRecord(value)) throw new DocumentError('typst/bad-json', 'The request body is not a JSON object.')
  return value
}

async function envelope(operation: () => unknown) {
  try {
    return { ok: true, value: await operation() }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error instanceof DocumentError ? error.code : 'typst/internal',
        message: error instanceof Error ? error.message : String(error),
        details: error instanceof DocumentError ? (error.details ?? {}) : {},
      },
    }
  }
}

function post(operation: Operation, limit: number, rejectMethod = false): Handler {
  return async (req, res) => {
    const result = await envelope(async () => {
      if (req.method !== 'POST') throw new DocumentError('typst/method', 'This endpoint accepts POST only.')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (size > limit)
          throw new DocumentError('typst/payload-too-large', `The request body exceeds ${limit} bytes.`)
        chunks.push(bytes)
      }
      return operation(parseBody(Buffer.concat(chunks).toString('utf8')))
    })
    if (rejectMethod && req.method !== 'POST') res.writeHead(405, { ...jsonHeaders, allow: 'POST' })
    else res.writeHead(200, jsonHeaders)
    res.end(JSON.stringify(result))
  }
}

function rpcBuild(build: Operation) {
  return async (request: Request) => {
    let frame: Body | undefined
    const result = await envelope(async () => {
      const media = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
      if (media !== 'application/json')
        throw new DocumentError('typst/content-type', 'This endpoint accepts application/json only.')
      const bytes = await request.arrayBuffer()
      if (bytes.byteLength > 4 * MiB)
        throw new DocumentError('typst/payload-too-large', 'The request body exceeds 4 MiB.')
      const body = parseBody(new TextDecoder().decode(bytes))
      if (body.type !== 'client-request') return build(body)
      frame = body
      return build(isRecord(body.payload) ? body.payload : {})
    })
    const response = frame ? { type: 'server-response', rpcId: frame.rpcId, result } : result
    return new Response(JSON.stringify(response), { headers: jsonHeaders })
  }
}

interface RouteRegistry {
  owner?: symbol
  handlers?: Map<string, Handler>
  routes?: Map<string, Disposer>
  plain?: Disposer
  plainHandler?: Handler
  rpc?: Disposer
  rpcHandler?: (request: Request) => Promise<Response>
}
declare global {
  var __DSH_SCHOLIA_ROUTES__: RouteRegistry | undefined
}

export function registerRoutes(
  ctx: HostContext,
  operations: Record<'build' | 'changes' | 'annotations' | 'resolve' | 'sourceLink' | 'status', Operation>,
) {
  const owner = Symbol()
  // Dispatch through stable registrations during overlapping Host activations.
  const slots = (globalThis.__DSH_SCHOLIA_ROUTES__ ??= {})
  slots.owner = owner
  const handlers = (slots.handlers ??= new Map())
  const registered = (slots.routes ??= new Map())
  if (slots.plain && !registered.has(routes.build)) registered.set(routes.build, slots.plain)
  function claim(path: string, kind: 'prefix' | 'exact', handler: Handler) {
    handlers.set(path, handler)
    if (path === routes.build) slots.plainHandler = handler
    if (!registered.has(path))
      registered.set(
        path,
        ctx.webServer.register({ path, kind, handler: (req, res) => handlers.get(path)!(req, res) }),
      )
  }
  claim(routes.build, 'exact', post(operations.build, MiB, true))
  claim(routes.changes, 'exact', post(operations.changes, MiB))
  claim(routes.status, 'exact', post(operations.status, 4 * MiB))
  claim(routes.annotations, 'exact', post(operations.annotations, 4 * MiB))
  claim(routes.resolve, 'exact', post(operations.resolve, 4 * MiB))
  claim(routes.sourceLink, 'exact', post(operations.sourceLink, MiB))
  claim(routes.vendor, 'prefix', handleVendor)
  slots.rpcHandler = rpcBuild(operations.build)
  slots.rpc ??= ctx.connection.fetch.register({
    path: routes.rpcBuild,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: (request) => slots.rpcHandler!(request),
  })
  ctx.effect(
    () => async () => {
      if (slots.owner !== owner) return
      const disposers = new Set(registered.values())
      if (slots.rpc) disposers.add(slots.rpc)
      registered.clear()
      handlers.clear()
      delete globalThis.__DSH_SCHOLIA_ROUTES__
      await Promise.all([...disposers].map((dispose) => dispose()))
    },
    'scholia: release routes',
  )
}
