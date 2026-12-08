import type { QueryPoint, SourceHit } from './types.js'
/**
 * Map rendered page coordinates back to source positions, the way SyncTeX does.
 *
 * Typst's own `jump_from_click` lives inside the compiler, so the only way to
 * reach it from a JavaScript plugin is through tinymist's preview server, which
 * exposes it over a small internal protocol:
 *
 * - the data plane accepts `src-point {"page_no":n,"x":px,"y":py}` (text frame);
 * - the control plane pushes `{"event":"editorScrollTo",...}` with the match.
 *
 * The protocol is undocumented and unversioned, so every failure here degrades to
 * "no source match" rather than breaking a build or a send.
 */

import { spawn } from 'node:child_process'

/** How long to wait for the preview server to announce its ports. */
const START_MS = 20000
/** How long to wait for the first successful compile. */
const COMPILE_MS = 20000
/** Per-point wait. A hit answers in a millisecond or two, a miss never answers. */
const HIT_MS = 140
/**
 * Read the two ports the preview server announces on its stderr.
 * @param text - everything the process has printed so far.
 * @returns the data and control ports, when both are known.
 */
function readPorts(text: string) {
  const control = /Control panel server listening on: [\d.]+:(\d+)/.exec(text)
  const data = /Data plane server listening on: [\d.]+:(\d+)/.exec(text)
  if (control === null || data === null) return undefined
  return { control: Number(control[1]), data: Number(data[1]) }
}

/**
 * Ask a running preview server where a page point comes from.
 *
 * The response carries no request id, so one query is in flight at a time.
 */
class PreviewSession {
  control?: WebSocket
  data?: WebSocket
  pending?: (message: { start?: unknown; filepath?: string }) => void
  exited = false

  /** Connect both planes and wait until the document has compiled. */
  async open(ports: { control: number; data: number }) {
    const control = (this.control = new WebSocket(`ws://127.0.0.1:${ports.control}/`))
    this.control.binaryType = 'arraybuffer'
    const compiled = new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      control.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return
        let message
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (message.event === 'compileStatus') finish(message.kind !== 'CompileError')
        if (message.event === 'editorScrollTo' && this.pending !== undefined) {
          this.pending(message)
          this.pending = undefined
        }
      })
      const timer = setTimeout(() => finish(false), COMPILE_MS)
      control.addEventListener('close', () => finish(false), { once: true })
      control.addEventListener('error', () => finish(false), { once: true })
    })
    if (!(await compiled)) throw new Error('Preview server did not compile the document.')

    const data = (this.data = new WebSocket(`ws://127.0.0.1:${ports.data}/`))
    this.data.binaryType = 'arraybuffer'
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, 3000)
      if (data.readyState === 1) return finish()
      data.addEventListener('open', finish, { once: true })
      data.addEventListener('error', finish, { once: true })
    })
    // `current` asks the server to start streaming the document.
    this.data.send('current')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  /**
   * Resolve one page point.
   * @param page - 1-based page number.
   * @param point - x and y in page points from the top-left corner.
   * @returns the source position, or undefined when nothing is under the point.
   */
  async resolve(page: number, [x, y]: [number, number]) {
    if (this.exited || this.data === undefined || this.data.readyState !== 1) return undefined
    const answer = new Promise<SourceHit | undefined>((resolve) => {
      let done = false
      const finish = (value: SourceHit | undefined) => {
        if (done) return
        done = true
        clearTimeout(timer)
        this.pending = undefined
        resolve(value)
      }
      this.pending = (message) => {
        const start = message.start
        if (!Array.isArray(start) || !Number.isInteger(start[0]) || !Number.isInteger(start[1]))
          return finish(undefined)
        finish({ line: start[0] + 1, column: start[1] + 1, filepath: message.filepath })
      }
      const timer = setTimeout(() => finish(undefined), HIT_MS)
    })
    try {
      this.data.send(`src-point ${JSON.stringify({ page_no: page, x, y })}`)
    } catch {
      return undefined
    }
    return answer
  }

  /** Close both planes; the server exits on its own once control disconnects. */
  close() {
    this.exited = true
    try {
      this.control?.close()
    } catch {
      // Already gone.
    }
    try {
      this.data?.close()
    } catch {
      // Already gone.
    }
  }
}

/**
 * Resolve page positions to source lines by running tinymist's preview server.
 *
 * The process is started for the duration of one request and then stopped: the
 * mapping is only needed when annotations are sent, and a long-lived server would
 * have to be supervised through reloads, crashes and workspace switches.
 * @param options - compiler path, project roots, entry file, and the queries.
 * @returns one match per query, in order, with undefined where nothing matched.
 */
export async function resolveSourceSpans({
  tinymistPath,
  cwd,
  root,
  entry,
  queries,
  signal,
}: {
  tinymistPath: string
  cwd: string
  root?: string
  entry: string
  queries: QueryPoint[][]
  signal?: AbortSignal
}) {
  if (typeof WebSocket !== 'function') {
    throw new Error('This Node runtime has no WebSocket, so source mapping is unavailable.')
  }
  if (queries.length === 0) return []

  const args = ['preview', '--no-open']
  if (root !== undefined) args.push('--root', root)
  args.push(entry)

  const child = spawn(tinymistPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const session = new PreviewSession()
  let buffered = ''
  let ports: ReturnType<typeof readPorts>
  const ready = new Promise<{ control: number; data: number }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview server did not start')), START_MS)
    const onData = (chunk: Buffer) => {
      if (ports !== undefined) return
      buffered = (buffered + chunk.toString()).slice(-64000)
      const found = readPorts(buffered)
      if (found !== undefined) {
        clearTimeout(timer)
        ports = found
        resolve(found)
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', () => {
      if (ports === undefined) {
        clearTimeout(timer)
        reject(new Error('preview server exited before it was ready'))
      }
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
  const stop = () => {
    session.close()
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 1000).unref?.()
  }
  signal?.addEventListener('abort', stop, { once: true })

  const results = new Array<SourceHit | undefined>(queries.length).fill(undefined)
  try {
    const found = await ready
    await session.open(found)
    for (let index = 0; index < queries.length; index += 1) {
      for (const [page, point] of queries[index]) {
        const hit = await session.resolve(page, point)
        if (hit !== undefined) {
          results[index] = hit
          break
        }
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
  }
  return results
}
