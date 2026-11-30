import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { AskAnyRequest, AskReply } from '@lucky/contracts/ask-config.js'

const CHANNEL = 'lucky:ask'
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
const owned = new Map<string, AskAnyRequest>()
let replyHandler: ((token: string, reply: AskReply) => void) | null = null

function token(): string { return randomUUID() }

if (channel !== null) {
  channel.onmessage = (event: MessageEvent): void => {
    const data = event.data as
      | { type?: string; token?: string; request?: AskAnyRequest; reply?: AskReply }
      | null
    if (data?.type === 'hello' && data.token && owned.has(data.token)) {
      channel.postMessage({ type: 'request', token: data.token, request: owned.get(data.token) })
    } else if (data?.type === 'reply' && data.token && owned.has(data.token) && data.reply) {
      owned.delete(data.token)
      replyHandler?.(data.token, data.reply)
    }
  }
}

/** Publish one request; returns its routing token for the shell window. */
export function askRequest(request: AskAnyRequest): string {
  const id = token()
  owned.set(id, request)
  channel?.postMessage({ type: 'request', token: id, request })
  return id
}

/** The opener listens once; only replies for requests this window opened pass. */
export function onAskReply(cb: (token: string, reply: AskReply) => void): () => void {
  replyHandler = cb
  return () => { if (replyHandler === cb) replyHandler = null }
}

/** Ask window: fetch the latest request for the token main bound to it. */
export function onAskRequest(tokenId: string, cb: (request: AskAnyRequest) => void): () => void {
  if (channel === null) return () => undefined
  const handler = (event: MessageEvent): void => {
    const data = event.data as { type?: string; token?: string; request?: AskAnyRequest } | null
    if (data?.type === 'request' && data.token === tokenId && data.request) cb(data.request)
  }
  channel.addEventListener('message', handler)
  channel.postMessage({ type: 'hello', token: tokenId })
  return () => { channel.removeEventListener('message', handler) }
}

/** Ask window verdict. */
export function askReply(tokenId: string, reply: AskReply): void {
  channel?.postMessage({ type: 'reply', token: tokenId, reply })
}
