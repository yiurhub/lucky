import { errorMessage } from '@lucky/util-core/errors.js'
/** WeChat (微信) iLink Bot platform adapter - Hermes
 *  `gateway/platforms/weixin.py` `WeixinAdapter` core-behavior port. Uses HTTP
 *  long-polling (`ilink/bot/getupdates`, 35s timeout) for inbound + the iLink
 *  sendmessage API for outbound. Every reply must echo the latest
 *  `context_token` for the peer (per-peer, disk-backed in Hermes).
 *
 *  Auth: Bearer token (config.token or WEIXIN_TOKEN env).
 *  Base URL: https://ilinkai.weixin.qq.com (configurable via extra.base_url).
 *
 *  Advanced Hermes features (AES-128-ECB CDN media, QR onboarding, typing
 *  state machine, disk-backed context_token store) are follow-ups. */
import type { BasePlatformAdapter, SendMetadata } from '../base-adapter.js'
import type { PlatformConfig, SendResult, InboundMessage, SessionSource } from '../types.js'
import { chunkMarkdown } from '../markdown.js'
import { dispatchInbound } from '../index.js'
import logger from '../logger.js'

const log = logger('gateway:weixin')
const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'
const MSG_TYPE_BOT = 2
const MSG_STATE_FINISH = 2
const ITEM_TEXT = 1
const MAX_MESSAGE_LENGTH = 2000

/** One inbound iLink message — the `getupdates` payload's per-message shape. */
interface WeixinInbound {
  from_user_id?: string
  user_id?: string
  item_list?: Array<{ text_item?: { text?: string } }>
  text?: string
  context_token?: string
}

export class WeixinAdapter implements BasePlatformAdapter {
  readonly kind = 'weixin'
  readonly displayName = '微信 (WeChat)'
  readonly platform: string
  onTransportLost?: (reason: string) => void

  private token!: string
  private baseUrl!: string
  private clientId!: string
  private polling = false
  private pollAbort?: AbortController
  /** Run id of the live poll loop: a request already in flight when the loop
   *  is replaced returns into a loop that is no longer the current one. */
  private pollToken = 0
  /** Per-peer context_token (every reply must echo the latest one). */
  private contextTokens = new Map<string, string>()

  constructor(instanceId: string) {
    this.platform = instanceId
  }

  connect = (opts: { config: PlatformConfig; isReconnect?: boolean }): Promise<boolean> => {
    const extra = opts.config.extra
    this.token = opts.config.token || (extra.token as string) || process.env.WEIXIN_TOKEN || ''
    this.baseUrl = ((extra.base_url as string) || process.env.WEIXIN_BASE_URL || ILINK_BASE_URL).replace(/\/+$/, '')
    this.clientId = (extra.client_id as string) || ''
    if (!this.token) {
      log.error('no token configured')
      return Promise.resolve(false)
    }
    this.polling = true
    void this.pollLoop(++this.pollToken)
    log.info('connected (long-polling started)')
    return Promise.resolve(true)
  }

  /** Long-poll getupdates (Hermes _poll_task parity). Each update -> InboundMessage.
   *  A rejected poll is the transport's own death check: an auth refusal is
   *  reported (a stale token never recovers by retrying), a transient one is
   *  retried here. */
  private async pollLoop(run: number): Promise<void> {
    while (this.polling && run === this.pollToken) {
      this.pollAbort = new AbortController()
      try {
        const res = await fetch(`${this.baseUrl}/ilink/bot/getupdates`, {
          method: 'POST',
          headers: this.headers(JSON.stringify({ client_id: this.clientId })),
          body: JSON.stringify({ client_id: this.clientId }),
          signal: this.pollAbort.signal,
        })
        // Long-poll returns 200 with updates (or a timeout body when idle).
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            this.polling = false
            log.error({ status: res.status }, 'getupdates refused — reconnecting')
            this.onTransportLost?.(`WeChat getupdates ${res.status}`)
            break
          }
          log.warn({ status: res.status }, 'getupdates non-200')
          await this.sleep(3000)
          continue
        }
        const data = (await res.json()) as { messages?: WeixinInbound[]; errcode?: number }
        if (data.errcode && data.errcode !== 0) {
          log.warn({ errcode: data.errcode }, 'getupdates error')
          await this.sleep(5000)
          continue
        }
        for (const msg of data.messages ?? []) void this.handleInbound(msg)
      } catch (e) {
        if (!this.polling || run !== this.pollToken) break
        if (!(e instanceof Error && e.name === 'AbortError')) {
          log.warn({ err: errorMessage(e) }, 'getupdates failed')
          await this.sleep(3000)
        }
      }
    }
  }

  /** Parse an inbound iLink message -> InboundMessage -> agent -> reply (Hermes parity).
   *  Non-text items have nothing admissible (the media fields are unverified
   *  for this API) and dsh rejects content-less prompts, so they stay
   *  undispatched. */
  private async handleInbound(msg: WeixinInbound): Promise<void> {
    const fromUserId = msg.from_user_id ?? msg.user_id
    const text = msg.item_list?.[0]?.text_item?.text ?? msg.text ?? ''
    if (!fromUserId || !text.trim()) return
    // Cache the context_token for this peer (replies must echo it).
    if (msg.context_token) this.contextTokens.set(fromUserId, msg.context_token)
    const source: SessionSource = {
      platform: this.platform,
      chatId: fromUserId,
      userId: fromUserId,
      name: fromUserId,
    }
    const inbound: InboundMessage = { source, text }
    try {
      const reply = await dispatchInbound(inbound)
      if (reply) await this.send(fromUserId, reply)
    } catch (e) {
      log.error({ err: errorMessage(e), fromUserId }, 'inbound handling failed')
    }
  }

  /** POST ilink/bot/sendmessage with iLink message format + context_token (Hermes _send_message parity). */
  send = async (chatId: string, content: string, _replyTo?: string, _metadata?: SendMetadata): Promise<SendResult> => {
    if (!content.trim()) return { success: true }
    for (const chunk of chunkMarkdown(content, MAX_MESSAGE_LENGTH)) {
      const result = await this.sendOne(chatId, chunk)
      if (!result.success) return result
    }
    return { success: true }
  }

  /** One text message — Weixin carries no markdown type, so the reply arrives
   *  as written and only the length splits it. */
  private async sendOne(chatId: string, content: string): Promise<SendResult> {
    try {
      const message = {
        from_user_id: '',
        to_user_id: chatId,
        client_id: this.clientId,
        message_type: MSG_TYPE_BOT,
        message_state: MSG_STATE_FINISH,
        item_list: [{ type: ITEM_TEXT, text_item: { text: content } }],
        ...(this.contextTokens.get(chatId) ? { context_token: this.contextTokens.get(chatId) } : {}),
      }
      const res = await fetch(`${this.baseUrl}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: this.headers(JSON.stringify({ msg: message })),
        body: JSON.stringify({ msg: message }),
      })
      const json = (await res.json()) as { errcode?: number; errmsg?: string }
      if (json.errcode && json.errcode !== 0) {
        return { success: false, error: `WeChat ${json.errcode}: ${json.errmsg}` }
      }
      return { success: true }
    } catch (e) {
      return { success: false, error: errorMessage(e) }
    }
  }

  /** iLink auth headers (AuthorizationType: ilink_bot_token + Bearer). */
  private headers(_body: string): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token' }
    if (this.token) h['Authorization'] = `Bearer ${this.token}`
    return h
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  disconnect = (): Promise<void> => {
    this.polling = false
    this.pollToken++
    this.pollAbort?.abort()
    return Promise.resolve()
  }
}
