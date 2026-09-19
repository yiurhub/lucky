import { errorMessage } from '@lucky/util-core/errors.js'
/** DingTalk (钉钉) platform adapter - Hermes `plugins/platforms/dingtalk/adapter.py`
 *  core-behavior port. DingTalk uses a **Stream** connection (WebSocket to
 *  DingTalk's gateway) for real-time message reception + per-message
 *  **session_webhook** URLs for replies (each incoming message carries its own
 *  reply endpoint). This replaces the Hermes dingtalk-stream SDK with direct
 *  WebSocket + fetch.
 *
 *  Auth: POST /v1.0/gateway/connections/open {clientId, clientSecret} -> ticket
 *  + endpoint. WS connect to {endpoint}?ticket={ticket}.
 *
 *  Config: extra.client_id (or DINGTALK_CLIENT_ID env) + extra.client_secret
 *  (or DINGTALK_CLIENT_SECRET env).
 *
 *  Advanced Hermes features (AI Cards, rich cards, media, group policy, @mention
 *  filtering, session_webhook expiry tracking) are follow-ups. */
import WebSocket from 'ws'
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js'
import { chunkMarkdown } from '../markdown.js'
import { dispatchInbound } from '../index.js'
import logger from '../logger.js'

const log = logger('gateway:dingtalk')
const OPEN_API = 'https://api.dingtalk.com'
const HEARTBEAT_MS = 30_000
const MAX_MESSAGE_LENGTH = 20000

/** Cached session_webhook per chat (with expiry) for reply routing. */
interface SessionWebhook {
  url: string
  expiresAt: number
}

/** One chatbot callback frame off the Stream socket. */
interface DingtalkMessage {
  conversationId?: string
  text?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  senderStaffId?: string
  senderNick?: string
  msgId?: string
}

export class DingTalkAdapter implements BasePlatformAdapter {
  readonly kind = 'dingtalk'
  readonly displayName = '钉钉 (DingTalk)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private clientId!: string
  private clientSecret!: string
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private webhooks = new Map<string, SessionWebhook>()
  private connected = false
  /** Set while an intentional disconnect runs, or once a death is reported:
   *  neither is a second transport death. */
  private stopped = false
  /** Whether the last heartbeat is still unanswered — a socket that died
   *  without a close event answers nothing. */
  private awaitingPong = false

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = async (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    this.clientId = (opts.config.extra.client_id as string) || process.env.DINGTALK_CLIENT_ID || ''
    this.clientSecret = (opts.config.extra.client_secret as string) || process.env.DINGTALK_CLIENT_SECRET || ''
    if (!this.clientId || !this.clientSecret) {
      log.error('client_id/client_secret not configured')
      return false
    }
    // Step 1: get the Stream ticket + endpoint.
    let ticket: string, endpoint: string
    try {
      const res = await fetch(`${OPEN_API}/v1.0/gateway/connections/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: this.clientId, clientSecret: this.clientSecret }),
      })
      const json = (await res.json()) as { ticket?: string; endpoint?: string }
      if (!json.ticket || !json.endpoint) {
        log.error({ json }, 'open gateway failed')
        return false
      }
      ticket = json.ticket
      endpoint = json.endpoint
    } catch (e) {
      log.error({ err: errorMessage(e) }, 'open gateway error')
      return false
    }
    // Step 2: connect the WebSocket.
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
        this.ws = new WebSocket(`${endpoint}?ticket=${encodeURIComponent(ticket)}`)
        this.ws.on('open', () => {
          log.info('stream ws open')
          this.connected = true
          this.startHeartbeat()
          done(true)
        })
        this.ws.on('message', (data: WebSocket.RawData) => {
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
          try {
            void this.onMessage(JSON.parse(buf.toString('utf8')) as DingtalkMessage)
          } catch (e) {
            log.warn({ err: errorMessage(e) }, 'ws parse failed')
          }
        })
        this.ws.on('close', (code: number) => {
          log.info({ code }, 'ws closed')
          this.cleanup()
          this.reportLost(`stream ws closed (${code})`)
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

  /** Process one Stream message: chatbot callback -> InboundMessage (adapter.py ChatbotHandler). */
  private async onMessage(msg: DingtalkMessage): Promise<void> {
    // DingTalk Stream frames: {conversationId, text, sessionWebhook, sessionWebhookExpiredTime, senderStaffId, msgId, ...}
    if (msg.conversationId && msg.text) {
      const chatId = msg.conversationId
      // Cache the session_webhook for this chat (with expiry).
      if (msg.sessionWebhook) {
        this.webhooks.set(chatId, {
          url: msg.sessionWebhook,
          expiresAt: msg.sessionWebhookExpiredTime ?? Date.now() + 7200_000,
        })
      }
      const source: SessionSource = {
        platform: this.platform,
        chatId,
        userId: msg.senderStaffId,
        name: msg.senderNick ?? chatId,
      }
      const inbound: InboundMessage = { source, text: msg.text, replyToMessageId: msg.msgId }
      try {
        const reply = await dispatchInbound(inbound)
        if (reply) await this.send(chatId, reply)
      } catch (e) {
        log.error({ err: errorMessage(e), chatId }, 'inbound handling failed')
      }
    }
  }

  /** Reply via the session_webhook URL (adapter.py send parity). Each incoming
   *  message carries its own reply URL - the adapter caches it per chat. */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    const hook = this.webhooks.get(chatId)
    if (!hook || Date.now() >= hook.expiresAt) return { success: false, error: 'no valid session_webhook for chat' }
    try {
      // DingTalk session_webhook accepts markdown: {msgtype:"markdown", markdown:{title, text}}.
      // The webhook stays valid for the whole session window, so a long reply
      // goes out as several messages instead of being cut at the cap.
      for (const chunk of chunkMarkdown(content, MAX_MESSAGE_LENGTH)) {
        const res = await fetch(hook.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { title: 'Lucky', text: chunk },
          }),
        })
        const json = (await res.json()) as { errcode?: number; errmsg?: string }
        if (json.errcode !== 0) return { success: false, error: `DingTalk ${json.errcode}: ${json.errmsg}` }
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  disconnect = (): Promise<void> => {
    this.stopped = true
    this.cleanup()
    return Promise.resolve()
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
    }, HEARTBEAT_MS)
    this.heartbeatTimer.unref()
  }

  /** Surface a transport death to the gateway, once per connection; a no-op
   *  once the connection is being torn down on purpose. */
  private reportLost(reason: string): void {
    if (this.stopped) return
    this.stopped = true
    this.onTransportLost?.(reason)
  }

  private cleanup(): void {
    this.connected = false
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
