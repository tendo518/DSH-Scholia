import type { IncomingMessage, ServerResponse } from 'node:http'

export type Body = Record<string, unknown>
export type Disposer = () => void | Promise<void>
export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
export type Operation = (body: Body) => unknown
export function isRecord(value: unknown): value is Body {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}
interface Execution {
  agent?: { id?: string; session?: { id: string } }
  signal?: AbortSignal
}
export interface Tool<T> {
  name: string
  description: string
  parameters: Body
  output: { schema: Body; render(args: Body, value: T): { type: 'text'; text: string }[] }
  isConcurrencySafe(): boolean
  execute(raw: Body, execution: Execution): Promise<T>
}
interface FileSessionHeader {
  readonly cwd?: string
}
interface OptionalServices {
  sessions: { get(id: string): { header: FileSessionHeader } | undefined }
  sessionPersistence: { stat(id: string): Promise<{ header: FileSessionHeader } | undefined> }
  sandboxPolicy: { readonly workspaceRoot: string }
  subprocess: { resolveExecutable(name: string): Promise<string> }
}
/** Structural subset of the services injected by this plugin. */
export interface HostContext {
  agents: {
    get(
      id: string,
    ): { session: object; model?: { current(): { provider: string; model: string } | undefined } } | undefined
  }
  workingDirectory: { get(session: object): string; defaultDirectory: string }
  systemPrompt: {
    section(section: { name: string; order: number; interpolate: boolean; text: string }): Disposer
  }
  tools: { register<T>(tool: Tool<T>): Disposer }
  webServer: { register(route: { kind: 'prefix' | 'exact'; path: string; handler: Handler }): Disposer }
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: 'buffered'
        fetch(req: Request): Promise<Response>
      }): Disposer
    }
  }
  get?<K extends keyof OptionalServices>(service: K): OptionalServices[K] | undefined
  on(event: 'agent/status', listener: (event: { agent?: { id: string }; status: string }) => void): Disposer
  effect(setup: () => Disposer, label: string): unknown
}
