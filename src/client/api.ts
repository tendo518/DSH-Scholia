import {
  routes,
  type Annotation,
  type PdfSourceLink,
  type PreviewBuild,
  type SourceMatch,
} from '../shared/document.js'

interface Responses {
  [routes.annotations]: {
    annotations: Annotation[]
    created?: Annotation[]
    skipped?: number
  }
  [routes.resolve]: { matches: SourceMatch[]; sourceLinkUnavailable?: boolean }
  [routes.sourceLink]: PdfSourceLink
  [routes.status]: { seq: number; status: string }
  [routes.build]: PreviewBuild
  [routes.changes]: { changed: boolean }
}
/** File-address grammar shared with the Workspace resource model. */
const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'
/**
 * Read a `dsh-resource://file/…` address without importing a Host util.
 * @param {string} address - the resource address.
 * @returns {{scope: string, sessionId?: string, path: string}|undefined} the parts.
 */
export function parseFileAddress(address: string) {
  try {
    if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return undefined
    const end = address.search(/[?#]/)
    const parts = address.slice(FILE_ADDRESS_PREFIX.length, end === -1 ? undefined : end).split('/')
    const scope = parts[0]
    const rest = parts.slice(1)
    if (scope === 'session') {
      const [id, ...segments] = rest
      if (id === undefined || id === '' || segments.length === 0) return undefined
      return { scope, sessionId: decodeURIComponent(id), path: segments.map(decodeURIComponent).join('/') }
    }
    if (scope === 'absolute') {
      const unc = rest[0] === '' && rest.length > 1
      const segments = (unc ? rest.slice(1) : rest).map(decodeURIComponent)
      if (segments.length === 0 || segments[0] === '') return undefined
      return { scope, path: unc ? `//${segments.join('/')}` : `/${segments.join('/')}` }
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * POST one JSON payload to a plain Host route.
 * @param {string} url - the route.
 * @param {object} payload - the body.
 * @param {AbortSignal} signal - cancellation.
 * @returns the unwrapped value.
 */
export async function postJson<K extends keyof Responses>(
  url: K,
  payload: object,
  signal?: AbortSignal,
): Promise<Responses[K]> {
  const response = await globalThis.fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
  const body = await response.json()
  if (body?.ok !== true) {
    throw Object.assign(new Error(body?.error?.message ?? 'Request failed'), {
      code: body?.error?.code,
      details: body?.error?.details,
    })
  }
  return body.value
}
