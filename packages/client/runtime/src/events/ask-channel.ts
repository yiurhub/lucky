import type { AskAnyRequest } from '@lucky/contracts/ask-config.js'

/** Same-origin request channel for the ask OS window. Main owns the window
 *  lifecycle; the question itself is data, so it does not cross IPC. */
const CHANNEL = 'lucky:ask'
let latest: AskAnyRequest | null = null
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)

export function askRequest(request: AskAnyRequest): void {
  latest = request
  channel?.postMessage({ type: 'request', request })
}

/** Subscribe to request pushes; on mount also asks the opener for the latest
 *  request so a window that was prewarmed/reloaded does not miss it. */
export function onAskRequest(cb: (request: AskAnyRequest) => void): () => void {
  if (channel === null) return () => undefined
  const handler = (event: MessageEvent): void => {
    const data = event.data as { type?: string; request?: AskAnyRequest } | null
    if (data?.type === 'hello' && latest !== null) {
      channel.postMessage({ type: 'request', request: latest })
    } else if (data?.type === 'request' && data.request) {
      cb(data.request)
    }
  }
  channel.addEventListener('message', handler)
  channel.postMessage({ type: 'hello' })
  return () => { channel.removeEventListener('message', handler) }
}
