import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ApprovalReply, ApprovalRequest } from '@lucky/contracts/approval-config.js'

const CHANNEL = 'lucky:approval'
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
const owned = new Map<string, ApprovalRequest>()
let replyHandler: ((token: string, reply: ApprovalReply) => void) | null = null

if (channel !== null) {
  channel.onmessage = (event: MessageEvent): void => {
    const data = event.data as
      | { type?: string; token?: string; request?: ApprovalRequest; reply?: ApprovalReply }
      | null
    if (data?.type === 'hello' && data.token && owned.has(data.token)) {
      channel.postMessage({ type: 'request', token: data.token, request: owned.get(data.token) })
    } else if (data?.type === 'reply' && data.token && owned.has(data.token) && data.reply) {
      owned.delete(data.token)
      replyHandler?.(data.token, data.reply)
    }
  }
}

export function approvalRequest(request: ApprovalRequest): string {
  const id = randomUUID()
  owned.set(id, request)
  channel?.postMessage({ type: 'request', token: id, request })
  return id
}

export function onApprovalReply(cb: (token: string, reply: ApprovalReply) => void): () => void {
  replyHandler = cb
  return () => { if (replyHandler === cb) replyHandler = null }
}

export function onApprovalRequest(tokenId: string, cb: (request: ApprovalRequest) => void): () => void {
  if (channel === null) return () => undefined
  const handler = (event: MessageEvent): void => {
    const data = event.data as { type?: string; token?: string; request?: ApprovalRequest } | null
    if (data?.type === 'request' && data.token === tokenId && data.request) cb(data.request)
  }
  channel.addEventListener('message', handler)
  channel.postMessage({ type: 'hello', token: tokenId })
  return () => { channel.removeEventListener('message', handler) }
}

export function approvalReply(tokenId: string, reply: ApprovalReply): void {
  channel?.postMessage({ type: 'reply', token: tokenId, reply })
}
