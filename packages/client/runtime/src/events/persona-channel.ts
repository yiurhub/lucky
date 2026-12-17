/** Same-origin channel for the transient persona flyout's bind action: the
 *  flyout closes at once and the persistent pet window performs the write, so
 *  the request is never aborted by the flyout window's teardown. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('lucky:persona')

export interface PersonaBindRequest {
  sessionId: string
  personaId: string
}

export function requestPersonaBind(sessionId: string, personaId: string): void {
  channel?.postMessage({ type: 'bind', sessionId, personaId })
}

export function onPersonaBindRequest(cb: (request: PersonaBindRequest) => void): () => void {
  if (channel === null) return () => undefined
  const handler = (event: MessageEvent): void => {
    const data = event.data as { type?: unknown; sessionId?: unknown; personaId?: unknown } | null
    if (data?.type !== 'bind') return
    if (typeof data.sessionId !== 'string' || typeof data.personaId !== 'string') return
    cb({ sessionId: data.sessionId, personaId: data.personaId })
  }
  channel.addEventListener('message', handler)
  return () => { channel.removeEventListener('message', handler) }
}
