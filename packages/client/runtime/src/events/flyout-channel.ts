/** Same-origin seed channel for transient flyout windows. Main owns the
 *  window; the values a flyout opens with are data. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('lucky:flyout')
const latest = new Map<string, unknown>()

export function flyoutState(kind: string, state: unknown): void {
  latest.set(kind, state)
  channel?.postMessage({ type: 'state', kind, state })
}

export function onFlyoutState(kind: string, cb: (state: unknown) => void): () => void {
  if (channel === null) return () => undefined
  const handler = (event: MessageEvent): void => {
    const data = event.data as { type?: string; kind?: string; state?: unknown } | null
    if (data?.type === 'hello' && data.kind === kind && latest.has(kind)) {
      channel.postMessage({ type: 'state', kind, state: latest.get(kind) })
    } else if (data?.type === 'state' && data.kind === kind) {
      cb(data.state)
    }
  }
  channel.addEventListener('message', handler)
  channel.postMessage({ type: 'hello', kind })
  return () => { channel.removeEventListener('message', handler) }
}
