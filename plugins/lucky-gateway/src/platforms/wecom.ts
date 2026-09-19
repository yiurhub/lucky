import { errorMessage } from '@lucky/util-core/errors.js'
/** WeCom (企业微信) AI Bot platform adapter - Hermes
 *  `plugins/platforms/wecom/adapter.py` core-behavior port. The WeCom AI Bot
 *  uses a **bidirectional WebSocket** to `wss://openws.work.weixin.qq.com`:
 *  subscribe on connect, receive `aibot_msg_callback` events, send
 *  `aibot_send_msg` commands - all as `{cmd, headers:{req_id}, body}` JSON
 *  frames over the same socket. Send responses are correlated by req_id
 *  (adapter.py:458 `_send_request` parity).
 *
 *  Config: extra.bot_id (or WECOM_BOT_ID env) + extra.secret (or WECOM_SECRET).
 *
 *  Advanced Hermes features (AES callback crypto, media upload, reply
 *  correlation via req_id, heartbeat probe, SSRF guards) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js'
import { chunkMarkdown } from '../markdown.js'
import { dispatchInbound } from '../index.js'
import logger from '../logger.js'

const log = logger('gateway:wecom')
const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com'
const HEARTBEAT_INTERVAL_MS = 30_000
const MAX_MESSAGE_LENGTH = 4000
const REQUEST_TIMEOUT_MS = 15_000

/** The inbound body of a message callback. Fields are optional because the
 *  same interface covers a text callback and a media one. */
interface WecomBody {
  chatid?: string
  chat_id?: string
  text?: string
  content?: string
  /** Present on media callbacks, whose text fields are absent. */
  message?: unknown
  user_id?: string
  user_name?: string
  req_id?: string
}

/** One WeCom AI Bot frame: a response correlated to a request, or a pushed
 *  callback. A frame is one or the other, never both. */
interface WecomFrame {
  cmd?: string
  type?: string
  headers?: { req_id?: string }
  req_id?: string
  body?: WecomBody
  code?: number
  ok?: boolean
  /** Failure text of a rejected command — the vendor carries it under either name. */
  msg?: string
  message?: string
}

/** One pending WebSocket request awaiting a correlated response. */
interface PendingRequest {
  resolve: (resp: WecomFrame) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class WeComAdapter implements BasePlatformAdapter {
  readonly kind = 'wecom'
  readonly displayName = '企业微信 (WeCom)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private botId!: string
  private secret!: string
  private wsUrl!: string
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reqCounter = 0
  private pending = new Map<string, PendingRequest>()
  /** Set while an intentional disconnect runs, or once a death is reported:
   *  neither is a second transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unanswered — a socket that died
   *  without a close event answers nothing. */
  private awaitingPong = false

  constructor(instanceId: string) {
    this.platform = instanceId
  }
  private connected = false

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.botId = (opts.config.extra.bot_id as string) || process.env.WECOM_BOT_ID || ''
    this.secret = (opts.config.extra.secret as string) || process.env.WECOM_SECRET || ''
    this.wsUrl = (opts.config.extra.websocket_url as string) || DEFAULT_WS_URL
    if (!this.botId || !this.secret) {
      log.error('bot_id/secret not configured')
      return false
    }
    this.stopped = false
    return new Promise<boolean>((resolve) => {
      let resolved = false
      const done = (ok: boolean) => {
        if (!resolved) {
          resolved = true
          resolve(ok)
        }
      }
      try {
        this.ws = new WebSocket(this.wsUrl)
        this.ws.on('open', () => {
          void this.onOpen(done)
        })
        this.ws.on('message', (data: WebSocket.RawData) => {
          try {
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
            this.onMessage(JSON.parse(buf.toString('utf8')) as WecomFrame)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'ws message parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed')
          this.cleanup()
          this.reportLost(`ws closed (${code})`)
        })
        this.ws.on('error', (err: Error) => {
          log.error({ err: err.message }, 'ws error')
          done(false)
        })
        setTimeout(() => { done(this.connected) }, 15_000)
      } catch {
        done(false)
      }
    })
  }

  /** On WS open: send aibot_subscribe, start heartbeat (adapter.py connect parity). */
  private async onOpen(done: (ok: boolean) => void): Promise<void> {
    try {
      const resp = await this.sendRequest('aibot_subscribe', { bot_id: this.botId, secret: this.secret })
      if (resp.code === 0 || resp.ok) {
        log.info('subscribed to WeCom AI Bot')
        this.connected = true
        this.startHeartbeat()
        done(true)
      } else {
        log.error({ resp }, 'subscribe failed')
        done(false)
      }
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'subscribe error')
      done(false)
    }
  }

  /** Protocol-level liveness: the WebSocket layer answers a ping with a pong,
   *  so an unanswered one is a socket that died without a close event. */
  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws
      if (this.awaitingPong) {
        this.reportLost('heartbeat unanswered')
        return
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      this.awaitingPong = true
      ws.ping(() => {
        this.awaitingPong = false
      })
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref()
  }

  /** Surface a transport death to the gateway, once per connection; a no-op
   *  once the connection is being torn down on purpose. */
  private reportLost(reason: string): void {
    if (this.stopped) return
    this.stopped = true
    this.onTransportLost?.(reason)
  }

  /** Process one WS message: route by cmd (adapter.py _listen_loop parity). */
  private onMessage(msg: WecomFrame): void {
    const cmd = msg.cmd ?? msg.type
    const reqId = msg.headers?.req_id ?? msg.req_id
    // Correlated response to a pending send_request.
    if (reqId && this.pending.has(reqId)) {
      const p = this.pending.get(reqId)
      if (p === undefined) return
      this.pending.delete(reqId)
      clearTimeout(p.timer)
      p.resolve(msg)
      return
    }
    // Inbound message callback.
    if (cmd === 'aibot_msg_callback' || cmd === 'aibot_callback') {
      void this.handleInbound(msg.body ?? msg)
    }
  }

  /** aibot_msg_callback -> InboundMessage -> agent -> reply (adapter.py:524).
   *  Media callbacks carry no text field this adapter can verify and nothing
   *  admissible — dsh rejects content-less prompts, so they stay undispatched. */
  private async handleInbound(body: WecomBody): Promise<void> {
    const chatId = body.chatid ?? body.chat_id
    const text = body.text ?? body.content ?? (typeof body.message === 'string' ? body.message : '')
    if (!chatId || !text.trim()) return
    const source: SessionSource = {
      platform: this.platform,
      chatId,
      userId: body.user_id,
      name: body.user_name ?? chatId,
    }
    const inbound: InboundMessage = { source, text, replyToMessageId: body.req_id }
    try {
      const reply = await dispatchInbound(inbound)
      if (reply) await this.send(chatId, reply, body.req_id)
    } catch (e) {
      log.error({ err: errorMessage(e), chatId }, 'inbound handling failed')
    }
  }

  /** Send aibot_send_msg via the WS (adapter.py:1422 send parity). Reply
   *  correlation: if replyTo is a req_id, use aibot_respond_msg instead. A
   *  reply longer than the message cap is split — WeCom correlates a reply to
   *  the request it answers, so only the first chunk carries the req_id and
   *  the rest go out as proactive messages. */
  send = async (chatId: string, content: string, replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim() || this.ws?.readyState !== WebSocket.OPEN) {
      return { success: !content.trim(), error: this.ws?.readyState !== WebSocket.OPEN ? 'not connected' : undefined }
    }
    const chunks = chunkMarkdown(content, MAX_MESSAGE_LENGTH)
    let last: SendResult = { success: false, error: 'empty reply' }
    for (let i = 0; i < chunks.length; i++) {
      last = await this.sendOne(chatId, chunks[i], i === 0 ? replyTo : undefined)
      if (!last.success) break
    }
    return last
  }

  /** One aibot frame: a correlated reply when answering an inbound request,
   *  a proactive send otherwise. */
  private async sendOne(chatId: string, content: string, replyTo?: string): Promise<SendResult> {
    try {
      const body: Record<string, unknown> = {
        chatid: chatId,
        msgtype: 'markdown',
        markdown: { content },
      }
      if (replyTo) body.req_id = replyTo
      const resp = await this.sendRequest(replyTo ? 'aibot_respond_msg' : 'aibot_send_msg', body)
      if (resp.code === 0 || resp.ok) return { success: true, messageId: resp.headers?.req_id }
      return { success: false, error: `WeCom ${resp.code}: ${resp.msg ?? resp.message}` }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** Send a {cmd, headers:{req_id}, body} frame + await the correlated
   *  response (adapter.py:458 _send_request parity). */
  private sendRequest(cmd: string, body: Record<string, unknown>): Promise<WecomFrame> {
    const reqId = `req_${++this.reqCounter}_${Date.now()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new Error(`WeCom ${cmd} timeout`))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(reqId, { resolve, reject, timer })
      try {
        this.ws?.send(JSON.stringify({ cmd, headers: { req_id: reqId }, body }))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(reqId)
        reject(e instanceof Error ? e : new Error(errorMessage(e)))
      }
    })
  }

  disconnect = (): Promise<void> => {
    this.stopped = true
    this.cleanup()
    return Promise.resolve()
  }

  private cleanup(): void {
    this.connected = false
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('disconnected'))
    }
    this.pending.clear()
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
