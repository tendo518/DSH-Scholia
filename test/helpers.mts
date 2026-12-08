import type { HostContext, Handler, Disposer, Tool } from '../src/host/context.js'
import type { AnnotationImage } from '../src/host/review-render.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
/**
 * Shared scaffolding for the tests.
 *
 * The plugin is a Host module, so a test builds the smallest Context that lets it
 * activate: route registration, tool registration, and a working directory. No
 * DSH runtime is involved, which is what makes these tests fast enough to keep.
 */

import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repository root, resolved from this file. */
export const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))

/**
 * Build a plugin Context that records what the bundle registers.
 * @param workspace - the working directory the Context reports.
 * @returns the Context, plus its route and tool registries.
 */
export const exampleWorkspace = () => {
  const path = process.env.DSH_SCHOLIA_TEST_WORKSPACE
  if (!path) throw new Error('Run this suite through its test entry point.')
  return path
}

export async function createContext(workspace = exampleWorkspace()) {
  // The Host keeps a process-wide route registry so a reload can repoint routes
  // without duplicate-registering them. Each test wants its own registry.
  Reflect.deleteProperty(globalThis, '__DSH_SCHOLIA_ROUTES__')
  const { apply } = await import('dsh-plugin-scholia')
  const plain = new Map<string, { handler: Handler }>()
  const tools = new Map<
    string,
    {
      execute(args: Record<string, unknown>, exec: object): Promise<unknown>
      renderOutput(args: Record<string, unknown>, value: unknown): string
    }
  >()
  const rpc = new Map<string, (request: Request) => Promise<Response>>()
  const disposers: Disposer[] = []
  const statusListeners = new Set<Parameters<HostContext['on']>[1]>()
  const ctx: HostContext = {
    webServer: { register: (route) => (plain.set(route.path, route), () => {}) },
    connection: { fetch: { register: (route) => (rpc.set(route.path, route.fetch), () => {}) } },
    tools: {
      register<T>(tool: Tool<T>) {
        tools.set(tool.name, {
          execute: (args, exec) => tool.execute(args, exec),
          renderOutput: (args, value) =>
            tool.output
              .render(args, value as T)
              .map(({ text }) => text)
              .join('\n'),
        })
        return () => {
          tools.delete(tool.name)
        }
      },
    },
    agents: { get: () => ({ session: { id: 'test-session' } }) },
    workingDirectory: { get: () => workspace, defaultDirectory: workspace },
    systemPrompt: { section: () => () => {} },
    on: (_event, listener) => {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    },
    get: () => undefined,
    effect: (callback) => {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  apply(ctx, {})
  return {
    ctx,
    plain,
    tools,
    rpc,
    emitStatus(sessionId: string, status: string) {
      for (const listener of statusListeners) listener({ agent: { id: sessionId }, status })
    },
    annotationImage: (args: Record<string, unknown>) =>
      tools
        .get('doc_annotation_image')!
        .execute(args, { agent: { id: 'test-session' } }) as Promise<AnnotationImage>,
    async dispose() {
      for (const dispose of disposers.reverse()) await dispose()
    },
  }
}

/**
 * Call one route the way the client does.
 * @param plain - the route registry.
 * @param path - route path, e.g. `/dsh-scholia/build`.
 * @param payload - JSON body.
 * @returns the decoded `{ ok, value }` envelope.
 */
export async function callRoute(plain: Map<string, { handler: Handler }>, path: string, payload: unknown) {
  const body = Buffer.from(JSON.stringify(payload))
  let out = ''
  await plain.get(path)!.handler(
    {
      method: 'POST',
      url: '/',
      async *[Symbol.asyncIterator]() {
        yield body
      },
    } as IncomingMessage,
    {
      writeHead: () => {},
      end: (chunk: string) => {
        out = chunk
      },
    } as unknown as ServerResponse,
  )
  return JSON.parse(out)
}

/**
 * Create a scratch directory for a test, emptied afterwards.
 * @param files - relative path to contents.
 * @returns the directory path.
 */
export async function scratch(files: Record<string, string>) {
  const root = await mkdtemp(join(dirname(exampleWorkspace()), 'project-'))
  for (const [path, contents] of Object.entries(files)) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, contents, 'utf8')
  }
  return root
}

/** Remove a scratch directory. */
export const cleanup = (path: string) => rm(path, { recursive: true, force: true })

/** Assert, with a message that survives a test runner's truncation. */
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** Assert two values are equal. */
export function equal(actual: unknown, expected: unknown, what: string) {
  const same = JSON.stringify(actual) === JSON.stringify(expected)
  if (!same) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}
