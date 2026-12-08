import * as React from 'react'
import { routes, type PdfSourceLink } from '../shared/document.js'
import { postJson } from './api.js'
import { failureOf } from './types.js'

type LinkState = { key: string } & (
  | { phase: 'loading' }
  | { phase: 'linked'; link: PdfSourceLink }
  | { phase: 'failed'; code?: string }
)

/** Reader consent belongs to the open PDF revision and never carries into another preview. */
export function usePdfSourceLink(
  sessionId: string,
  file: string | undefined,
  version: string | undefined,
  pdfDigest: string | undefined,
) {
  const key = file && version && pdfDigest ? JSON.stringify([sessionId, file, version, pdfDigest]) : undefined
  const [state, setState] = React.useState<LinkState>()
  const current = state?.key === key ? state : undefined
  const request = React.useRef<AbortController | undefined>(undefined)
  React.useEffect(() => () => request.current?.abort(), [key])

  async function toggle() {
    if (key === undefined || current?.phase === 'loading') return
    if (current?.phase === 'linked') {
      setState(undefined)
      return
    }
    request.current?.abort()
    const active = new AbortController()
    request.current = active
    setState({ key, phase: 'loading' })
    try {
      const link = await postJson(routes.sourceLink, { sessionId, file, version, pdfDigest }, active.signal)
      if (!active.signal.aborted) setState({ key, phase: 'linked', link })
    } catch (error) {
      if (!active.signal.aborted) setState({ key, phase: 'failed', code: failureOf(error).code })
    }
  }

  function invalidate() {
    setState((previous) =>
      previous?.key === key && previous?.phase === 'linked'
        ? { key: previous.key, phase: 'failed', code: 'pdf/source-link-stale' }
        : previous,
    )
  }

  return { current, ready: key !== undefined, toggle, invalidate }
}
