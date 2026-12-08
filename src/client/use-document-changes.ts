import * as React from 'react'
import { routes } from '../shared/document.js'
import { postJson } from './api.js'

/** Poll metadata for the displayed revision. Only the reader can request a replacement. */
export function useDocumentChanges(
  sessionId: string,
  file: string | undefined,
  version: string | undefined,
  loading: boolean,
) {
  const [changedVersion, setChangedVersion] = React.useState<string>()
  React.useEffect(() => {
    if (!file || !version || loading) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      if (globalThis.document?.visibilityState !== 'hidden') {
        try {
          const result = await postJson(routes.changes, { sessionId, file, version }, controller.signal)
          if (!controller.signal.aborted) setChangedVersion(result.changed ? version : undefined)
        } catch {
          // A transient probe failure leaves the PDF and last known status in place.
        }
      }
      if (!controller.signal.aborted) timer = globalThis.setTimeout(check, 2500)
    }
    void check()
    return () => {
      controller.abort()
      globalThis.clearTimeout(timer)
    }
  }, [file, loading, sessionId, version])
  return version !== undefined && changedVersion === version
}
