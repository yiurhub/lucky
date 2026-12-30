/**
 * The messaging gateway engine (Hermes gateway/ parity), engine-neutral. It
 * owns the platform adapter registry, inbound dispatch, delivery, the session
 * reset clock and the per-chat voice modes; the agent integration binds it
 * through {@link GatewayHostPort} (turns, sessions, activity, credentials) and
 * publishes the returned service face as its own `gateway` service. Nothing
 * here imports an agent engine.
 *
 * One broken platform never blocks the others: each connect runs in its
 * own try/catch and lands in `status` so the gateway stays partially up.
 */

import type { AgentGatewayService } from '@lucky/agent-contract'
import type {
  BasePlatformAdapter,
  PlatformAdapterFactory,
  SendMetadata,
  VoiceChannelInfo,
} from './base-adapter.js'
import {
  loadGatewayConfig,
  mutateGatewayConfigDocument,
  readGatewayConfigFile,
  writeGatewayConfigDocument,
  secretRef,
} from './config.js'
import { resolveSecrets, secretSlotsOf } from './secrets.js'
import type {
  DeliveryTarget,
  PlatformConfig,
  SendResult,
  InboundMessage,
  InboundAttachment,
  SessionResetPolicy,
  SessionSource,
  VoiceMode,
} from './types.js'
import logger, { gatewayLogs, setGatewayActivityListener, type GatewayLogEntry } from './logger.js'
import { handleWebhookRequest } from './platforms/webhook.js'
import { createStreamedReply, type StreamedReply } from './streaming.js'
import { clearTurn, noteTurn, takeVerdict, turnTargetOf } from './parks.js'
import {
  describeAttachments,
  extractOutboundMedia,
  fileTurnInputs,
  imageTurnInputs,
  loadOutboundMedia,
  MAX_MEDIA_BYTES,
  DEFAULT_CAPTION_LIMIT,
  mediaCaptionSplit,
  mediaKindOf,
  TELEGRAM_CAPTION_LIMIT,
  type OutboundMedia,
} from './media.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { transcribeInbound } from './transcribe.js'

const log = logger('gateway')

/** Adapter factories by adapter type (telegram, discord, …) — one factory
 *  serves every instance of its type. */
const factories = new Map<string, PlatformAdapterFactory>()
/** Adapter types that receive over an HTTP mount instead of a live adapter. */
const ROUTE_MOUNTED = new Set(['webhook'])
/** Live adapters by instance id (only connected ones). */
const adapters = new Map<string, BasePlatformAdapter>()
/** Per-instance connect status (connected / error / disabled). */
const status = new Map<string, { platform: string; state: 'connected' | 'error' | 'disabled'; error?: string }>()
/** Per-instance message counters since boot (visualization stats). */
const metrics = new Map<string, { inbound: number; outbound: number; failed: number }>()
const bumpMetric = (id: string, key: 'inbound' | 'outbound' | 'failed'): void => {
  let m = metrics.get(id)
  if (!m) {
    m = { inbound: 0, outbound: 0, failed: 0 }
    metrics.set(id, m)
  }
  m[key] += 1
}

/** The agent integration the engine drives — its only surface into the host it
 *  runs on: turns and sessions are the host's, activity is read from its
 *  session log, credentials from its store. */
export interface GatewayHostPort {
  /** Create the session an unbound instance's next conversation runs in. */
  createSession(): Promise<string>
  /** Speak one reply through the host TTS service; undefined keeps it text. */
  synthesizeVoice?(text: string, sessionId: string): Promise<Buffer | undefined>
  /** Transcribe one 16 kHz mono s16le clip through the host STT service. */
  transcribePcm?(pcm: Buffer): Promise<string>
  /** Drive one turn; `onDelta` streams content deltas (an empty one marks the
   *  break between two assistant segments), images/files ride the turn. */
  turn(
    sessionId: string,
    text: string,
    opts?: {
      onDelta?: (delta: string) => void
      images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>
      files?: Array<{ data: Uint8Array; name?: string }>
    },
  ): Promise<{ sessionId: string; reply: string }>
  /** Last activity of one session's log, or null when it cannot be read. */
  lastActivity(sessionId: string): Promise<number | null>
  /** One credential reference's current value, or null while unconfigured. */
  resolveCredential(ref: string): Promise<string | null>
  /** Whether one credential reference is configured, without reading it. */
  describeCredential(ref: string): Promise<{ configured: boolean }>
  /** Store one credential reference's value. */
  setCredential(ref: string, value: string): Promise<void>
}

/** The host the engine is bound to — set by {@link createGateway}, read by the
 *  module functions and by `parks.ts`. */
let host: GatewayHostPort | null = null

/** Session id one inbound message drives: the instance's bound session, or
 *  none — the bridge then creates one through dsh's own session seam, and the
 *  id it returns is what the caller binds. Nothing here derives an id: a
 *  content-addressed one survives its own deletion and comes back as a ghost. */
async function boundSessionIdOf(instanceId: string): Promise<string> {
  const chosen = (await loadGatewayConfig()).platforms[instanceId]?.sessionId
  return chosen ?? ''
}

/** Persist one instance's session binding — the one document write the picker
 *  route and the first-conversation auto-bind both use. `onlyIfUnset` leaves an
 *  explicit choice alone, so a turn that started before the operator picked a
 *  session cannot overwrite the pick. False for an instance the file lacks. */
async function writeSessionBinding(
  instanceId: string,
  sessionId: string | null,
  onlyIfUnset = false,
): Promise<boolean> {
  return mutateGatewayConfigDocument((doc) => {
    const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown> | undefined>
    const entry = platforms[instanceId]
    if (!entry || (onlyIfUnset && entry.session_id)) return { value: false }
    if (sessionId) {
      entry.session_id = sessionId
      sessionInstances.set(sessionId, instanceId)
    } else {
      delete entry.session_id
      for (const [sid, iid] of sessionInstances) if (iid === instanceId) sessionInstances.delete(sid)
    }
    return { doc, value: true }
  })
}

/** The mode one chat's `/voice` last set, unset while it has none — the config
 *  default (`autoTts`) then decides (run_voice.py:283). Keyed by chat, the way
 *  hermes keys `_voice_mode`; two chats of one bot keep separate modes. */
async function voiceModeOf(instanceId: string, chatId: string): Promise<VoiceMode | undefined> {
  return (await loadGatewayConfig()).platforms[instanceId]?.voiceModes?.[chatId]
}

/** Hermes run.py `_is_duplicate_voice_transcript`: the STT pipeline can emit
 *  the same utterance more than once, which otherwise opens a second turn and
 *  a second reply. Recent transcripts are compared per (chat, sender) over a
 *  12-second window; exact repeats and ≥0.95-similar texts are suppressed. */
const VOICE_DEDUP_WINDOW_MS = 12_000
const recentVoiceTranscripts = new Map<string, Array<{ at: number; text: string }>>()

function normalizeTranscript(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '')
}

/** Levenshtein ratio, the closest JS stand-in for difflib's SequenceMatcher
 *  ratio the reference uses. */
function transcriptRatio(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  let prev = new Uint32Array(cols)
  let cur = new Uint32Array(cols)
  for (let j = 0; j < cols; j++) prev[j] = j
  for (let i = 1; i < rows; i++) {
    cur[0] = i
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = cur
    cur = swap
  }
  return 1 - prev[cols - 1] / Math.max(a.length, b.length)
}

function isDuplicateVoiceTranscript(key: string, transcript: string): boolean {
  const normalized = normalizeTranscript(transcript)
  if (!normalized) return false
  const now = Date.now()
  const recent = (recentVoiceTranscripts.get(key) ?? []).filter(row => now - row.at <= VOICE_DEDUP_WINDOW_MS)
  for (const prior of recent) {
    if (prior.text === normalized) {
      recentVoiceTranscripts.set(key, recent)
      return true
    }
    if (prior.text.length >= 16 && normalized.length >= 16 && transcriptRatio(prior.text, normalized) >= 0.95) {
      recentVoiceTranscripts.set(key, recent)
      return true
    }
  }
  recent.push({ at: now, text: normalized })
  recentVoiceTranscripts.set(key, recent.slice(-5))
  return false
}

/** Persist one chat's `/voice` mode. A field write on the raw document, like
 *  the session binding, so a command and a hand edit never clobber each
 *  other's key. False for an instance the file lacks. */
async function writeVoiceMode(instanceId: string, chatId: string, mode: VoiceMode): Promise<boolean> {
  return mutateGatewayConfigDocument((doc) => {
    const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown> | undefined>
    const entry = platforms[instanceId]
    if (!entry) return { value: false }
    const modes = (entry.voice_modes ?? {}) as Record<string, VoiceMode>
    modes[chatId] = mode
    entry.voice_modes = modes
    return { doc, value: true }
  })
}

/** What the `/voice` command resolves about the turn it was typed in: the chat
 *  whose mode it reads or writes, the sender (who `/voice channel` joins for)
 *  and the server that chat is in. */
export interface VoiceTarget {
  instanceId: string
  source: SessionSource
  chatId: string
  userId?: string
  guildId?: string
  supportsVoiceChannel: boolean
}

/** Senders an instance admits (Hermes `authz_mixin._is_user_authorized`).
 *  `extra.allow_from` lists the user ids allowed to drive it, comma-separated;
 *  `*` among them admits everyone. Listing senders is opt-in — an instance that
 *  lists nobody is unrestricted, because a gate that closes on an unconfigured
 *  bot locks out one that was already working. A webhook instance is exempt:
 *  its routes already authenticated the caller by HMAC, so no sender identity
 *  exists to list. */
function senderAdmitted(config: PlatformConfig | undefined, source: SessionSource): boolean {
  if (config?.platform === 'webhook') return true
  const raw = config?.extra.allow_from
  const list = typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? raw : []
  const ids = list.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean)
  if (ids.length === 0) return true
  return ids.includes('*') || (!!source.userId && ids.includes(source.userId))
}

/** When each sender was last refused, so a flood of unauthorized messages
 *  cannot turn the refusal itself into a relay (authz_mixin rate-limits its
 *  unauthorized-DM response for the same reason). */
const refusedAt = new Map<string, number>()
const REFUSAL_WINDOW_MS = 60_000


/** Refuse one unauthorized sender: a warning naming who was turned away (an
 *  operator has to see it), and one message back telling the sender so — a
 *  silent drop reads as a broken bot to a legitimate user the operator has not
 *  listed yet. Repeats inside the window answer nothing. */
function refuseSender(source: SessionSource): string {
  const key = `${source.platform}:${source.userId ?? ''}`
  const now = Date.now()
  if (now - (refusedAt.get(key) ?? 0) < REFUSAL_WINDOW_MS) return ''
  if (refusedAt.size > 1000) refusedAt.clear()
  refusedAt.set(key, now)
  return '抱歉，我还没有被授权与你对话。'
}

/** Dispatch an inbound message to the agent (called by platform adapters).
 *  `onDelta` carries the reply's deltas to the caller's stream sink. */
export async function dispatchInbound(msg: InboundMessage, onDelta?: (delta: string) => void): Promise<string> {
  const instanceId = msg.source.platform
  bumpMetric(instanceId, 'inbound')
  const cfg = await loadGatewayConfig()
  if (!senderAdmitted(cfg.platforms[instanceId], msg.source)) {
    log.warn(
      { platform: msg.source.platform, userId: msg.source.userId, chatId: msg.source.chatId },
      'unauthorized sender refused',
    )
    return refuseSender(msg.source)
  }
  noteActivity(instanceId, msg.source.chatId, cfg.sessionReset)
  log.info({ chatId: msg.source.chatId }, `inbound ${instanceId}: ${msg.text.slice(0, 120)}`)
  // A park waiting on this instance takes the message as its verdict instead
  // of letting it start a turn; the resumed turn's reply streams into the
  // message the question was asked in. Only the park's own chat can answer it.
  if (await takeVerdict(instanceId, msg.source.chatId, msg.text)) return ''
  const agent = host
  if (!agent) return '(gateway not wired — no callback)'
  /** Bind the instance to a session; a failed write is a panel showing the
   *  wrong session, never a failed reply. */
  const bind = async (sessionId: string, onlyIfUnset = false): Promise<void> => {
    await writeSessionBinding(instanceId, sessionId, onlyIfUnset).catch((e: unknown) => {
      log.warn({ err: errorMessage(e) }, 'session auto-bind failed') },
    )
  }
  let id = await boundSessionIdOf(instanceId)
  // An unbound instance has no session yet: create one through the host's
  // session seam and bind it BEFORE the turn. Binding after would leave a
  // second first-message running in a session of its own, only one of which the
  // instance can ever be on.
  if (!id) {
    id = await agent.createSession()
    await bind(id, true)
  }
  // Where the park relay asks when a tool call in this turn needs a human
  // decision (see parks.ts).
  noteTurn(instanceId, id, msg.source)
  let claimed = id
  try {
    // The session's permissions stay exactly what the engine established for
    // it. An approval that comes up is put to this chat by the park relay
    // (the agent integration's parks listener), the same way hermes answers
    // one in chat.
    const instanceConfig = (await loadGatewayConfig()).platforms[instanceId]
    // A voice note becomes words before the turn sees it — but only when the
    // message carries no text of its own: a platform that transcribes for us
    // (DingTalk's `recognition`) already delivered the words as text, and
    // running the recognizer over the same audio would say it twice.
    const transcriptKey = `${instanceId}\u0000${msg.source.chatId}\u0000${msg.source.userId ?? ''}`
    const voice =
      instanceConfig?.sttEnabled && !msg.text.trim()
        ? await transcribeInbound(
          pcm => agent.transcribePcm === undefined
            ? Promise.reject(new Error('STT service unavailable'))
            : agent.transcribePcm(pcm),
          msg.attachments,
          instanceConfig.sttEchoTranscripts,
          text => isDuplicateVoiceTranscript(transcriptKey, text),
        )
        : { prefix: '', rest: msg.attachments ?? [], echo: [], dropped: 0 }
    // Hermes drops a voice-only turn whose every transcript was a repeat:
    // no echo, no second agent run.
    if (!msg.text.trim() && voice.dropped > 0 && voice.prefix === '' && voice.echo.length === 0) {
      log.info({ instanceId, chatId: msg.source.chatId }, 'duplicate voice transcript suppressed')
      return ''
    }
    for (const line of voice.echo) {
      await adapters.get(instanceId)?.send(msg.source.chatId, line).catch(() => undefined)
    }
    // Whatever the turn carries as media rides it as attachment blocks —
    // raster as native images, everything else as files the engine commits
    // verbatim; only an attachment with no bytes of its own is text.
    // `voice.prefix` is empty or ends in a blank line, so the transcript
    // block rides above whatever the sender typed.
    const rest = voice.rest
    const images = imageTurnInputs(rest)
    const files = fileTurnInputs(rest)
    const result = await agent.turn(id, `${voice.prefix}${msg.text}${describeAttachments(rest)}`, {
      ...(onDelta ? { onDelta } : {}),
      ...(images ? { images } : {}),
      ...(files ? { files } : {}),
    })
    // The bound session was deleted while the turn was being prepared and the
    // host answered from a fresh one — that id is the instance's now.
    if (result.sessionId !== id) {
      await bind(result.sessionId)
      noteTurn(instanceId, result.sessionId, msg.source)
      claimed = result.sessionId
    }
    return result.reply
  } finally {
    // The park claim dies with the turn that raised it (parks.ts).
    clearTurn(id)
    if (claimed !== id) clearTurn(claimed)
  }
}

/** Register an adapter factory for a platform type. Platform modules call
 *  this at import time so `initGateway` can discover them; every instance of
 *  that type is built through the one factory, from its own config. */
export function registerPlatform(name: string, factory: PlatformAdapterFactory): void {
  factories.set(name, factory)
}

/** Failures a retry cannot fix (hermes `_send_chunk`'s permanent list) and
 *  failures it must not retry — a timeout may already have delivered. QQ's
 *  dedup refusal belongs here: retrying a duplicate reply resends it. */
const PERMANENT_SEND_ERROR = /invalid|forbidden|not found|bad request|unauthorized|消息被去重|40054005/i
const TIMEOUT_SEND_ERROR = /timeout|timed out|etimedout|aborted/i
/** Server-requested backoff — Telegram answers flood control with
 *  "Too Many Requests: retry after N", which beats our own schedule. */
const RETRY_AFTER_SECONDS = /retry\s+(?:in\s+)?(\d+(?:\.\d+)?)/i
const SEND_ATTEMPTS = 3
const SEND_BACKOFF_MS = 1000

/** Send once, retrying a transient failure up to 3× at 1s/2s backoff
 *  (base.py:4196). A permanent failure or a timeout returns as it came back,
 *  and a server-requested retry after is waited out instead of the schedule. */
async function sendWithRetry(attemptSend: () => Promise<SendResult>): Promise<SendResult> {
  for (let attempt = 0; ; attempt++) {
    const result = await attemptSend()
    const error = result.error ?? ''
    if (result.success || attempt >= SEND_ATTEMPTS - 1) return result
    if (PERMANENT_SEND_ERROR.test(error) || TIMEOUT_SEND_ERROR.test(error)) return result
    const requested = RETRY_AFTER_SECONDS.exec(error)?.[1]
    const delay = requested ? Number(requested) * 1000 : SEND_BACKOFF_MS * 2 ** attempt
    log.warn({ err: error, attempt: attempt + 1, delayMs: delay }, 'send failed — retrying')
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}

/** Wrap an adapter's outbound delivery methods so every send — including the
 *  adapters' own reply-to-origin sends that never pass through deliver() —
 *  bumps the platform's outbound/failed counters, lands a delivery log and
 *  gets one retry policy. Typing indicators, streaming progressive edits of an
 *  already-counted message, and WS management frames stay uncounted. */
function instrumentOutbound(adapter: BasePlatformAdapter): void {
  const send = adapter.send.bind(adapter)
  adapter.send = async (chatId, content, replyTo, metadata) => {
    const result = await sendWithRetry(() => send(chatId, content, replyTo, metadata))
    bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed')
    log[result.success ? 'info' : 'warn'](
      { platform: adapter.platform, chatId, ok: result.success, ...(result.error ? { err: result.error } : {}) },
      'outbound',
    )
    return result
  }
  const sendImage = adapter.sendImage?.bind(adapter)
  if (adapter.sendImage && sendImage) {
    adapter.sendImage = async (chatId, image, caption, metadata) => {
      const result = await sendWithRetry(() => sendImage(chatId, image, caption, metadata))
      bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed')
      return result
    }
  }
  for (const key of ['sendVoice', 'sendVideo', 'sendDocument'] as const) {
    const orig = adapter[key]?.bind(adapter)
    if (!orig) continue
    adapter[key] = async (chatId: string, source: Buffer | string, caption?: string, metadata?: SendMetadata) => {
      const result = await sendWithRetry(() => orig(chatId, source, caption, metadata))
      bumpMetric(adapter.platform, result.success ? 'outbound' : 'failed')
      return result
    }
  }
}

/** Auto-reconnect for a transport an adapter reported dead. The retry chain
 *  starts at the death report and ends when a connect succeeds — nothing
 *  probes a live instance. Delay is exponential with full jitter and a cap,
 *  so instances that dropped together do not come back in lockstep. */
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 60_000
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
const reconnectAttempts = new Map<string, number>()
/** Set while the gateway is being torn down: the close event of an intentional
 *  disconnect is not a transport death and must not arm a reconnect. */
let stopping = false
/** Monotonic tree counter: every init/shutdown invalidates connects that were
 *  awaiting credentials or a transport in the previous tree. Without it a
 *  late connect publishes an adapter after its tree was disposed (HMR reload,
 *  config reload), leaving two sockets on one bot and every inbound twice. */
let lifecycleEpoch = 0
/** Per-instance connect counter: a newer connect (manual reconnect, reconnect
 *  timer) supersedes an older in-flight one for the same instance. */
const connectEpochs = new Map<string, number>()

function nextConnectEpoch(instanceId: string): number {
  const epoch = (connectEpochs.get(instanceId) ?? 0) + 1
  connectEpochs.set(instanceId, epoch)
  return epoch
}

function invalidateConnect(instanceId: string): void {
  connectEpochs.set(instanceId, (connectEpochs.get(instanceId) ?? 0) + 1)
}

/** Read-through helper so checks after an await are not narrowed away by the
 *  compiler (the tree can be stopped while a connect is waiting). */
function isStopping(): boolean {
  return stopping
}

function backoffMs(attempt: number): number {
  const ceiling = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt)
  return ceiling / 2 + Math.random() * (ceiling / 2)
}

/** Drop an instance's pending auto-reconnect (manual reconnect / shutdown). */
function cancelReconnect(instanceId: string): void {
  const timer = reconnectTimers.get(instanceId)
  if (timer) clearTimeout(timer)
  reconnectTimers.delete(instanceId)
  reconnectAttempts.delete(instanceId)
}

/** Arm the next attempt for one instance, if none is armed. */
function scheduleReconnect(instanceId: string): void {
  if (stopping || reconnectTimers.has(instanceId)) return
  const attempt = reconnectAttempts.get(instanceId) ?? 0
  reconnectAttempts.set(instanceId, attempt + 1)
  const delay = backoffMs(attempt)
  const timer = setTimeout(() => {
    reconnectTimers.delete(instanceId)
    void reestablish(instanceId)
  }, delay)
  timer.unref()
  reconnectTimers.set(instanceId, timer)
  log.info({ instance: instanceId, attempt: attempt + 1, delayMs: Math.round(delay) }, 'reconnect scheduled')
}

/** One re-establish attempt — a failure arms the next one, unless the instance
 *  is gone from the config or was disabled while it was down. */
async function reestablish(instanceId: string): Promise<void> {
  const pcfg = (await loadGatewayConfig()).platforms[instanceId]
  if (stopping) return
  if (!pcfg?.enabled) {
    cancelReconnect(instanceId)
    return
  }
  await connectPlatform(instanceId, pcfg, true)
  if (isStopping()) return
  if (status.get(instanceId)?.state === 'connected') reconnectAttempts.delete(instanceId)
  else scheduleReconnect(instanceId)
}

/** An adapter's transport died: the instance stops reporting as connected, so
 *  a send fails loud instead of landing nowhere, and a reconnect is armed. A
 *  report from an adapter the registry no longer holds — a death that arrived
 *  after the instance was replaced or shut down — is dropped. */
function handleTransportLost(instanceId: string, adapter: BasePlatformAdapter, reason: string): void {
  if (stopping || adapters.get(instanceId) !== adapter) return
  adapters.delete(instanceId)
  status.set(instanceId, { platform: adapter.kind, state: 'error', error: reason })
  log.warn({ instance: instanceId, err: reason }, 'transport lost')
  void adapter.disconnect().catch(() => undefined)
  scheduleReconnect(instanceId)
}

/** Connect one instance by config; never throws. The declared credential
 *  references resolve first, so a bot whose secret is missing reports that
 *  instead of connecting secretless. */
async function connectPlatform(instanceId: string, config: PlatformConfig, isReconnect = false): Promise<void> {
  const treeEpoch = lifecycleEpoch
  const connectEpoch = nextConnectEpoch(instanceId)
  const current = (): boolean =>
    !isStopping() && treeEpoch === lifecycleEpoch && connectEpochs.get(instanceId) === connectEpoch
  if (!config.enabled) {
    status.set(instanceId, { platform: config.platform, state: 'disabled' })
    return
  }
  let resolved: PlatformConfig
  try {
    resolved = await resolveSecrets(host, instanceId, config)
  } catch (e) {
    if (!current()) return
    status.set(instanceId, { platform: config.platform, state: 'error', error: errorMessage(e) })
    log.error({ err: errorMessage(e) }, `credentials for ${instanceId} unresolved`)
    return
  }
  if (!current()) return
  const factory = factories.get(config.platform)
  if (!factory) {
    // A route-mounted type receives over HTTP rather than a socket, so having
    // no adapter is its normal state rather than a failure.
    status.set(
      instanceId,
      ROUTE_MOUNTED.has(config.platform)
        ? { platform: config.platform, state: 'connected' }
        : { platform: config.platform, state: 'error', error: `no adapter registered for "${config.platform}"` },
    )
    return
  }
  // One live transport per instance: a reconnect replaces the adapter, and an
  // old socket left open keeps dispatching the same events — every reply then
  // goes out twice. Drop the previous adapter before the new one connects.
  const previous = adapters.get(instanceId)
  if (previous) {
    adapters.delete(instanceId)
    await previous.disconnect().catch(() => undefined)
    if (!current()) return
  }
  const adapter = factory(resolved, instanceId)
  instrumentOutbound(adapter)
  adapter.onTransportLost = (reason) => { handleTransportLost(instanceId, adapter, reason) }
  try {
    const ok = await adapter.connect({ config: resolved, isReconnect })
    if (!current()) {
      await adapter.disconnect().catch(() => undefined)
      return
    }
    if (ok) {
      adapters.set(instanceId, adapter)
      status.set(instanceId, { platform: config.platform, state: 'connected' })
      log.info(`connected ${instanceId} (${config.platform})`)
      // The instance asks to be announced: a cold (re)connect says so in the
      // chat it talks to, an automatic reconnect stays silent. No known chat
      // (never spoken to, no home channel) means nothing to announce.
      if (resolved.gatewayRestartNotification && !isReconnect) {
        const chat = lastChat.get(instanceId) ?? resolved.lastChatId ?? resolved.homeChannel?.chatId
        if (chat) void adapter.send(chat, '◐ 网关已重启，连接已恢复。').catch(() => undefined)
      }
    } else {
      await adapter.disconnect().catch(() => undefined)
      status.set(instanceId, { platform: config.platform, state: 'error', error: 'connect returned false' })
    }
  } catch (e) {
    await adapter.disconnect().catch(() => undefined)
    if (!current()) return
    status.set(instanceId, { platform: config.platform, state: 'error', error: errorMessage(e) })
    log.error({ err: errorMessage(e) }, `connect ${instanceId} failed`)
  }
}

/** Load the gateway config and connect every instance (plugin hook). No-op
 *  when no config exists or no instance is enabled. */
export async function initGateway(): Promise<void> {
  stopping = false
  const epoch = ++lifecycleEpoch
  await registerBundledPlatforms()
  if (epoch !== lifecycleEpoch || isStopping()) return
  const cfg = await loadGatewayConfig()
  if (epoch !== lifecycleEpoch || isStopping()) return
  sessionInstances.clear()
  for (const [id, pcfg] of Object.entries(cfg.platforms)) {
    if (!pcfg) continue
    if (epoch !== lifecycleEpoch || isStopping()) return
    if (pcfg.sessionId) sessionInstances.set(pcfg.sessionId, id)
    if (pcfg.lastChatId) lastChat.set(id, pcfg.lastChatId)
    await connectPlatform(id, pcfg)
  }
  if (epoch === lifecycleEpoch && !isStopping()) await startSessionReset()
}

/** Register every bundled platform adapter (telegram, discord, …). Lazy-imported
 *  so a missing optional dependency never breaks the gateway core. */
async function registerBundledPlatforms(): Promise<void> {
  const bundles: Array<[string, Promise<{ new (instanceId: string): BasePlatformAdapter }>]> = [
    ['telegram', import('./platforms/telegram.js').then(m => m.TelegramAdapter)],
    ['discord', import('./platforms/discord.js').then(m => m.DiscordAdapter)],
    ['feishu', import('./platforms/feishu.js').then(m => m.FeishuAdapter)],
    ['wecom', import('./platforms/wecom.js').then(m => m.WeComAdapter)],
    ['dingtalk', import('./platforms/dingtalk.js').then(m => m.DingTalkAdapter)],
    ['weixin', import('./platforms/weixin.js').then(m => m.WeixinAdapter)],
    ['qqbot', import('./platforms/qqbot.js').then(m => m.QQBotAdapter)],
  ]
  for (const [platform, adapterImport] of bundles) {
    try {
      const Adapter = await adapterImport
      registerPlatform(platform, (_cfg, instanceId) => new Adapter(instanceId))
    } catch (e) {
      log.debug({ err: errorMessage(e) }, `${platform} adapter load skipped`)
    }
  }
}

/** Disconnect every live adapter (shutdown / config reload). */
export async function shutdownGateway(): Promise<void> {
  stopping = true
  lifecycleEpoch += 1
  for (const instanceId of new Set([...reconnectTimers.keys(), ...connectEpochs.keys()])) {
    cancelReconnect(instanceId)
    invalidateConnect(instanceId)
  }
  stopSessionReset()
  const live = [...adapters.values()]
  adapters.clear()
  status.clear()
  sessionInstances.clear()
  await Promise.allSettled(live.map(a => a.disconnect().catch(() => undefined)))
  log.info('gateway stopped')
}

/** Route a delivery to the target instance's adapter (delivery.py DeliveryRouter).
 *  Metrics + the delivery log ride the instrumented adapter.send, so the
 *  adapters' own reply sends count through the same wrap — only the
 *  not-connected rejection is counted here (it never reaches a send). */
export async function deliver(target: DeliveryTarget, content: string, replyTo?: string): Promise<SendResult> {
  const adapter = adapters.get(target.platform)
  if (!adapter) {
    bumpMetric(target.platform, 'failed')
    return { success: false, error: `instance "${target.platform}" not connected` }
  }
  const chatId = target.chatId ?? (await loadGatewayConfig()).platforms[target.platform]?.homeChannel?.chatId
  if (!chatId) return { success: false, error: `no chat id + no home channel for "${target.platform}"` }
  return adapter.send(chatId, content, replyTo)
}

/** Progressive-edit sink for one inbound message's reply (streaming.ts). */
export function streamSink(msg: InboundMessage): StreamedReply {
  const instanceId = msg.source.platform
  const adapter = getAdapter(instanceId)
  return createStreamedReply(
    adapter?.kind ?? '',
    instanceId,
    msg.source.chatId,
    getAdapter,
    // Every settled segment is stripped exactly as the reply is: the media
    // extraction below turns those references into attachments of their own,
    // so a reference left in the text lands in the chat twice.
    adapter ? text => extractMedia(adapter, text).remainder : undefined,
  )
}

/** One outbound message's media references, split from its text. Only an
 *  adapter that can carry files extracts them: a reference left in the text of
 *  a platform that would drop it is worse than one that arrives as-is. */
function extractMedia(adapter: BasePlatformAdapter, content: string): { media: OutboundMedia[]; remainder: string } {
  const capable = adapter.sendImage !== undefined || adapter.sendVoice !== undefined
    || adapter.sendVideo !== undefined || adapter.sendDocument !== undefined
  return capable ? extractOutboundMedia(content) : { media: [], remainder: content }
}

/** The media leg of one outbound message: each item routed to its native
 *  sender by kind (scheduler_delivery.py:1144 — audio→voice, video→video,
 *  raster→image, else document). An absent sender or a failed send degrades
 *  the way hermes' base defaults do (base.py `_send_media_fallback_notice`):
 *  the source link as text for images, an in-chat "couldn't deliver" notice
 *  for the rest — a media failure never silently drops content.
 *  `caption` is the reply text `mediaCaptionSplit` chose to ride this bubble;
 *  the return says whether it went out that way. */
async function deliverMedia(
  adapter: BasePlatformAdapter,
  chatId: string,
  media: OutboundMedia[],
  replyTo?: string,
  caption?: string,
): Promise<void> {
  let captionDelivered = false
  for (const item of media) {
    const name = item.source.split(/[\\/]/).pop()
    const bytes = await loadOutboundMedia(item)
    const source: Buffer | string = bytes ?? item.source
    // `isVoice` is the [[audio_as_voice]] marker's claim: it tells the adapter
    // to route ANY audio format through the voice sender (transcoding where
    // the platform needs it), the way hermes passes `is_voice` (base.py:186).
    const metadata = { fileName: name, source: item.source, isVoice: item.isVoice }
    const kind = mediaKindOf(adapter.kind, item.source, item.isVoice, item.asDocument)
    const send =
      kind === 'voice' ? adapter.sendVoice?.bind(adapter)
        : kind === 'video' ? adapter.sendVideo?.bind(adapter)
          : kind === 'document' ? adapter.sendDocument?.bind(adapter)
            : adapter.sendImage?.bind(adapter)
    // Only the item the split chose carries the text, and only if its own send
    // succeeds: a caption eaten by a failed upload would take the reply with it.
    const itemCaption = captionDelivered ? undefined : caption
    const result = await send?.(chatId, source, itemCaption, metadata).catch(() => undefined)
    if (result?.success) {
      if (itemCaption !== undefined) captionDelivered = true
      continue
    }
    if (itemCaption) await adapter.send(chatId, itemCaption, replyTo).catch(() => undefined)
    if (kind === 'image') await adapter.send(chatId, item.source, replyTo).catch(() => undefined)
    else await adapter.send(chatId, `⚠️ Couldn't deliver the ${kind} attachment${name ? ` (${name})` : ''}.`, replyTo).catch(() => undefined)
  }
}

/** The reply leg of an inbound exchange: force-close the streaming preview,
 *  answer in voice where the instance asked for it, deliver extracted media
 *  through the platform's media API, then send the text remainder. An edit
 *  failure inside the sink degrades to the ordinary send; a sink that streamed
 *  the reply's segments as their own messages leaves nothing to send here. */
export async function deliverReply(msg: InboundMessage, reply: string, sink?: StreamedReply): Promise<void> {
  const adapter = adapters.get(msg.source.platform)
  if (!adapter) {
    log.warn({ platform: msg.source.platform, chatId: msg.source.chatId, chars: reply.length }, 'reply dropped: platform not connected')
    return
  }
  const chatId = msg.source.chatId
  const { media, remainder } = extractMedia(adapter, reply)
  const live = (await sink?.finalize()) ?? false
  // Auto-TTS plays before the text, and a caption that carried the whole reply
  // takes the text send's place (base.py:4410-4434).
  const voiceCaption = live ? false : await speakReply(msg, adapter, remainder, media.length)
  // The text may ride the media bubble instead of going as its own message
  // (hermes `_media_caption_split`): Telegram holds a caption to 1024, the
  // rest share one conservative ceiling. A streamed reply already showed its
  // text live, so only an unstreamed reply offers it as a caption.
  const { caption, text } = mediaCaptionSplit(
    live ? '' : remainder,
    media,
    adapter.kind === 'telegram' ? TELEGRAM_CAPTION_LIMIT : DEFAULT_CAPTION_LIMIT,
  )
  if (!live && text.trim() && !voiceCaption) {
    // Hermes logs a failed final send instead of dropping it silently; the
    // instrumented adapter already counted it, this names the reply path.
    const sent = await adapter.send(chatId, text, msg.replyToMessageId)
    if (!sent.success) log.warn({ platform: adapter.platform, chatId, err: sent.error }, 'reply send failed')
  }
  // A media send that carried the caption IS the whole reply; one that failed
  // hands the text back inside, so nothing is sent twice and nothing is lost.
  await deliverMedia(adapter, chatId, media, msg.replyToMessageId, caption)
}

/** The auto-TTS leg of a reply, if the instance asked for it and the inbound
 *  message was a voice one. True when the synthesized voice carried the whole
 *  reply as its caption — the caller then skips the text send. */
async function speakReply(
  msg: InboundMessage,
  adapter: BasePlatformAdapter,
  replyText: string,
  attachmentCount: number,
): Promise<boolean> {
  // Hermes `_should_send_voice_reply` (run_voice.py:283), minus its
  // streaming-TTS check (lucky has none): the mode `/voice` set for THIS chat
  // decides, and the `auto_tts` config default applies only while that chat
  // has no mode of its own. Every condition has to hold — a reply that already
  // carries media is never doubled either.
  const config = (await loadGatewayConfig()).platforms[msg.source.platform]
  const mode = config?.voiceModes?.[msg.source.chatId]
  const voiceIn = (msg.attachments ?? []).some(a => a.kind === 'voice')
  // The config default is voice-first there too: `_wants_auto_tts`
  // (base.py:4038) requires a voice message for the `auto_tts` fallback, while
  // an explicit `/voice tts` mode speaks everything.
  const speaks = mode === 'all'
    || (mode === 'voice_only' && voiceIn)
    || (mode === undefined && config?.autoTts === true && voiceIn)
  if (attachmentCount > 0 || !speaks || adapter.sendVoice === undefined || !replyText.trim()) {
    return false
  }
  const bytes = await host?.synthesizeVoice?.(replyText, await boundSessionIdOf(msg.source.platform))
  if (bytes === undefined) return false
  // In a voice channel the reply is SPOKEN there instead of sent as a voice
  // message (run_voice.py:364 `_deliver_voice_reply`). The text still goes out:
  // nothing in a voice channel carries it. A playback failure falls through to
  // the voice message rather than leaving the reply unheard.
  const guildId = msg.source.guildId
  if (guildId && adapter.isInVoiceChannel?.(guildId)) {
    const played = await adapter.playInVoiceChannel?.(guildId, bytes).catch(() => undefined)
    if (played) return false
    log.warn({ instance: msg.source.platform, guildId }, 'voice-channel playback failed — sending the voice message')
  }
  // Telegram renders the reply text inside a voice message's caption; nothing
  // else does, so only there does the caption replace the text send.
  const caption = adapter.kind === 'telegram' && replyText.length <= 1024 ? replyText : undefined
  const sent = await adapter.sendVoice(msg.source.chatId, bytes, caption, {
    fileName: 'reply.ogg',
    source: '',
    isVoice: true,
  }).catch(() => undefined)
  if (!sent?.success) {
    log.warn({ err: sent?.error }, 'auto-tts voice send failed — the reply goes out as text')
    return false
  }
  bumpMetric(msg.source.platform, 'outbound')
  return caption !== undefined
}

/** Connected instance ids (for SessionContext.connectedPlatforms). */
export function getConnectedInstances(): string[] {
  return [...adapters.keys()]
}

/** Get a connected adapter by instance id (for mounting webhook routes etc). */
export function getAdapter(instanceId: string): BasePlatformAdapter | undefined {
  return adapters.get(instanceId)
}

/** Snapshot of every instance's status (for the gateway dashboard / health). */
export function getGatewayStatus(): GatewayStatusSnapshot['platforms'] {
  return [...status.entries()].map(([id, s]) => ({ id, ...s }))
}

/** Visualization snapshot for the gateway page. Every row is one instance:
 *  `id` addresses it, `platform` says which adapter type runs it. */
export interface GatewayStatusSnapshot {
  available: boolean
  platforms: Array<{ id: string; platform: string; state: string; error?: string }>
  connected: string[]
  metrics: Record<string, { inbound: number; outbound: number; failed: number }>
  logs: GatewayLogEntry[]
}

function statusSnapshot(): GatewayStatusSnapshot {
  return {
    available: true,
    platforms: getGatewayStatus(),
    connected: getConnectedInstances(),
    metrics: Object.fromEntries(metrics),
    logs: gatewayLogs(100),
  }
}

/** Configured session-reset policy (Hermes `session_reset` parity). One
 *  instance drives one dsh session, and the policy says when that conversation
 *  starts over: at a fixed hour, after an idle stretch, or either.
 *
 *  The idle clock is dsh's own — the bound session's log stamps every event, so
 *  its last event time IS the last activity, and a restart reads it back rather
 *  than trusting a lucky-side clock that a reload would lose. Nothing polls: an
 *  instance's next due instant is computed once and one timer is aimed at it.
 *  The reset itself is the binding drop the manual path uses — dsh's log is
 *  append-only, so starting over IS a new session. */
const resetTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** A longer delay than this overflows the timer and fires at once, so an
 *  over-long idle window is re-armed in steps. */
const TIMER_MAX_MS = 2 ** 31 - 1
const IDLE_MODES = new Set(['idle', 'both'])
/** Chat each instance last talked to — where a reset notice goes. dsh knows
 *  sessions, not platform chats, so the origin chat is lucky's own fact. */
const lastChat = new Map<string, string>()

/** Session → gateway instance binding, mirrored from the config on connect and
 *  on every write. The park relay falls back to it when a turn lost its
 *  in-memory claim (a host restart, or the operator driving the bound session
 *  from the dsh window). */
const sessionInstances = new Map<string, string>()
export function instanceForSession(sessionId: string): string | undefined {
  return sessionInstances.get(sessionId)
}
export function lastChatOf(instanceId: string): string | undefined {
  return lastChat.get(instanceId)
}

/** Persist the chat an instance last spoke in — a field write on the raw
 *  document, like the session binding, so a command or a hand edit never
 *  clobbers another key. Best effort: a notice without a destination is worse
 *  than none, but a failed write must not cost the message that triggered it. */
async function rememberChat(instanceId: string, chatId: string): Promise<void> {
  try {
    await mutateGatewayConfigDocument((doc) => {
      const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown> | undefined>
      const entry = platforms[instanceId]
      if (!entry) return { value: undefined }
      entry.last_chat_id = chatId
      return { doc, value: undefined }
    })
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'last-chat write failed')
  }
}
let dailyTimer: ReturnType<typeof setTimeout> | null = null

/** Last activity of the session an instance drives: the final event of the
 *  bound session's log, read through the host. Null when the instance is
 *  unbound or the host cannot read the log — the idle clock then stays
 *  unarmed rather than guessing (the host logs why). */
async function lastActivityOf(instanceId: string): Promise<number | null> {
  const sessionId = await boundSessionIdOf(instanceId)
  if (!sessionId || !host) return null
  return host.lastActivity(sessionId)
}

/** Aim one instance's timer at an absolute due instant. */
function armResetTimer(instanceId: string, due: number, fire: () => void): void {
  const armed = resetTimers.get(instanceId)
  if (armed) clearTimeout(armed)
  const timer = setTimeout(fire, Math.min(Math.max(due - Date.now(), 0), TIMER_MAX_MS))
  timer.unref()
  resetTimers.set(instanceId, timer)
}

/** A conversation happened: the instance's idle deadline moves to the
 *  configured window from now. Called on every admitted inbound message, so
 *  the clock is never older than the last thing said. */
function noteActivity(instanceId: string, chatId: string, policy: SessionResetPolicy): void {
  if (lastChat.get(instanceId) !== chatId) void rememberChat(instanceId, chatId)
  lastChat.set(instanceId, chatId)
  if (!IDLE_MODES.has(policy.mode)) return
  armResetTimer(instanceId, Date.now() + policy.idleMinutes * 60_000, () => void fireIdle(instanceId))
}

/** Idle deadline reached: re-read the log, since a turn under way may have
 *  moved the clock past a timer armed from a stale read or capped by
 *  {@link TIMER_MAX_MS}. */
async function fireIdle(instanceId: string): Promise<void> {
  resetTimers.delete(instanceId)
  const policy = (await loadGatewayConfig()).sessionReset
  if (!IDLE_MODES.has(policy.mode)) return
  const last = await lastActivityOf(instanceId)
  if (last === null) return
  const due = last + policy.idleMinutes * 60_000
  if (Date.now() < due) {
    armResetTimer(instanceId, due, () => void fireIdle(instanceId))
    return
  }
  await resetInstance(instanceId, policy, `闲置超过 ${durationText(policy.idleMinutes)}`)
}

/** Arm the daily timer at the next occurrence of the configured hour. */
function armDaily(policy: SessionResetPolicy): void {
  if (dailyTimer) clearTimeout(dailyTimer)
  dailyTimer = null
  if (policy.mode !== 'daily' && policy.mode !== 'both') return
  const next = new Date()
  next.setHours(policy.atHour, 0, 0, 0)
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1)
  dailyTimer = setTimeout(() => void fireDaily(), Math.min(next.getTime() - Date.now(), TIMER_MAX_MS))
  dailyTimer.unref()
}

/** Daily tick: every bound instance starts over, then the next day is armed. */
async function fireDaily(): Promise<void> {
  dailyTimer = null
  const { platforms, sessionReset } = await loadGatewayConfig()
  if (sessionReset.mode !== 'daily' && sessionReset.mode !== 'both') return
  for (const instanceId of Object.keys(platforms)) {
    await resetInstance(instanceId, sessionReset, `每日 ${sessionReset.atHour}:00 定时`)
  }
  armDaily(sessionReset)
}

/** Start one instance's conversation over: drop the binding so the next
 *  inbound message creates a fresh session through dsh's own seam, then tell
 *  the chat it talks to when the policy asks and its platform is not
 *  excluded. An instance with no conversation yet has nothing to reset. */
async function resetInstance(instanceId: string, policy: SessionResetPolicy, reason: string): Promise<void> {
  const pcfg = (await loadGatewayConfig()).platforms[instanceId]
  if (!pcfg?.sessionId) return
  if (!(await writeSessionBinding(instanceId, null).catch(() => false))) return
  const armed = resetTimers.get(instanceId)
  if (armed) clearTimeout(armed)
  resetTimers.delete(instanceId)
  log.info({ instance: instanceId, reason }, 'session reset')
  const chatId = lastChat.get(instanceId)
  const adapter = adapters.get(instanceId)
  if (!policy.notify || !chatId || !adapter) return
  if (policy.notifyExcludePlatforms.includes(pcfg.platform)) return
  await adapter.send(chatId, `◐ 会话已自动重置（${reason}），本次对话重新开始。`).catch(() => undefined)
}

/** Human-readable length for the reset notice. */
function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours && rest) return `${hours}h ${rest}m`
  return hours ? `${hours}h` : `${rest}m`
}

/** Arm the reset policy for the configured instances (boot / config reload).
 *  An unbound instance has no conversation yet — its clock starts with its
 *  first message, and one already past its deadline resets now. */
export async function startSessionReset(): Promise<void> {
  stopSessionReset()
  const { platforms, sessionReset } = await loadGatewayConfig()
  if (IDLE_MODES.has(sessionReset.mode)) {
    for (const [instanceId, pcfg] of Object.entries(platforms)) {
      if (!pcfg?.enabled) continue
      const last = await lastActivityOf(instanceId)
      if (last === null) continue
      const due = last + sessionReset.idleMinutes * 60_000
      if (due > Date.now()) armResetTimer(instanceId, due, () => void fireIdle(instanceId))
      else await fireIdle(instanceId)
    }
  }
  armDaily(sessionReset)
}

/** Drop every reset timer (shutdown / config reload). */
export function stopSessionReset(): void {
  for (const timer of resetTimers.values()) clearTimeout(timer)
  resetTimers.clear()
  if (dailyTimer) clearTimeout(dailyTimer)
  dailyTimer = null
}

/** Resolved credential presence, briefly. The console asks for a slot whenever
 *  an instance editor opens, so one describe read serves the panel until the
 *  value is rewritten. */
const credentialPresenceCache = new Map<string, { at: number; configured: boolean }>()
const CREDENTIAL_CACHE_MS = 30_000

/** Add per-reference credential presence to every instance: a slot with no
 *  stored value is otherwise indistinguishable from one that has one, and the
 *  only symptom is a connect that returns false. Presence only — the read view
 *  of the host's seam carries no value. */
async function withCredentialPresence(cfg: unknown): Promise<unknown> {
  const seam = host
  if (!seam) throw new Error('gateway engine not bound to a host')
  const platforms = (cfg as { platforms?: Record<string, Record<string, unknown>> }).platforms ?? {}
  const decorated = await Promise.all(
    Object.entries(platforms).map(async ([id, entry]) => {
      const refs = Object.values((entry.credentialRefs ?? {}) as Record<string, string>)
      const presence = await Promise.all(
        refs.map(async (ref) => {
          const hit = credentialPresenceCache.get(ref)
          if (hit !== undefined && Date.now() - hit.at < CREDENTIAL_CACHE_MS) return [ref, hit.configured] as const
          const configured = (await seam.describeCredential(ref)).configured
          credentialPresenceCache.set(ref, { at: Date.now(), configured })
          return [ref, configured] as const
        }),
      )
      return [id, { ...entry, credentialConfigured: Object.fromEntries(presence) }] as const
    }),
  )
  return { ...(cfg as object), platforms: Object.fromEntries(decorated) }
}

/** The engine's published surface — the contract's `gateway` service plus the
 *  inbound round-trip the webhook and feishu handlers share. */
export interface GatewayEngine extends AgentGatewayService {
  inbound(source: SessionSource, text: string, attachments?: InboundAttachment[]): Promise<string | null>
}

/** Bind the engine to its host and return the service face the agent
 *  integration publishes. One engine per process: the adapter registry, the
 *  metrics and the timers are module state. */
export function createGateway(h: GatewayHostPort, onActivity?: () => void): GatewayEngine {
  host = h
  setGatewayActivityListener(onActivity)
  return new GatewayEngineImpl()
}

/** The service methods — everything the contract's `gateway` service exposes. */
class GatewayEngineImpl implements GatewayEngine {
  status(): GatewayStatusSnapshot {
    return statusSnapshot()
  }

  logs(): GatewayLogEntry[] {
    return gatewayLogs(200)
  }

  async config(): Promise<unknown> {
    return withCredentialPresence(await loadGatewayConfig())
  }

  /** Persist the config and reconnect instances to match it. */
  async updateConfig(cfg: unknown): Promise<void> {
    await writeGatewayConfigDocument(cfg as Record<string, unknown>)
    await shutdownGateway()
    await initGateway()
  }

  /** Reconnect one instance (load config → connect just that entry). A manual
   *  reconnect replaces any auto-reconnect chain already armed for it. */
  async reconnect(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    cancelReconnect(instanceId)
    invalidateConnect(instanceId)
    const adapter = adapters.get(instanceId)
    if (adapter) {
      adapters.delete(instanceId)
      await adapter.disconnect().catch(() => undefined)
    }
    const cfg = await loadGatewayConfig()
    const pcfg = cfg.platforms[instanceId]
    if (!pcfg) return { ok: false, error: `instance "${instanceId}" not configured` }
    await connectPlatform(instanceId, pcfg)
    const s = status.get(instanceId)
    return s?.state === 'connected' ? { ok: true } : { ok: false, error: s?.error ?? 'connect failed' }
  }

  /** Point an instance at the session it drives, or clear the binding so the
   *  next conversation creates its own through dsh's session seam. Only the
   *  next turn reads it, so nothing reconnects. */
  async setSessionBinding(instanceId: string, sessionId: string | null): Promise<{ ok: boolean; error?: string }> {
    return (await writeSessionBinding(instanceId, sessionId))
      ? { ok: true }
      : { ok: false, error: `instance "${instanceId}" not configured` }
  }

  /** The reference one instance's secret slot writes to. A slot the instance
   *  already declares answers as-is; a slot its platform takes but its file
   *  predates (a platform that gained a field, or an instance created before
   *  one existed) gets the reference its own id derives, declared on the spot —
   *  the same name `credentialRefsOf` would have minted, so a stored secret is
   *  never orphaned. A slot the platform does not take stays undeclared, so a
   *  write cannot land under a name no adapter reads. */
  async credentialRef(instanceId: string, slot: string): Promise<string | null> {
    const outcome = await mutateGatewayConfigDocument<{ ref: string | null; declared: boolean }>((doc) => {
      const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown> | undefined>
      const entry = platforms[instanceId]
      if (!entry || typeof entry.platform !== 'string') return { value: { ref: null, declared: false } }
      const refs = (entry.credential_refs ?? {}) as Record<string, string | undefined>
      const existing = refs[slot]
      if (existing) return { value: { ref: existing, declared: false } }
      // A route-mounted type has no credential slots: each webhook route carries
      // its own shared secret in `extra.routes`, so nothing would read a slot.
      if (ROUTE_MOUNTED.has(entry.platform) || !secretSlotsOf(entry.platform).includes(slot)) {
        return { value: { ref: null, declared: false } }
      }
      const next = secretRef(instanceId, slot)
      entry.credential_refs = { ...refs, [slot]: next }
      return { doc, value: { ref: next, declared: true } }
    })
    if (outcome.declared) log.info({ instance: instanceId, slot }, 'credential slot declared')
    return outcome.ref
  }

  /** The value one instance's slot currently resolves to, so an operator can
   *  see the secret they set is the one stored. A read: the reference is taken
   *  from the instance's config as it stands (nothing declared on the spot, so
   *  a read never rewrites the document), falling back to the derived name a
   *  write would have minted — the name a slot its file predates resolves
   *  through. Null when nothing is stored there. */
  async credentialValue(instanceId: string, slot: string): Promise<string | null> {
    const doc = (await readGatewayConfigFile()) ?? {}
    const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown> | undefined>
    const entry = platforms[instanceId]
    if (!entry || typeof entry.platform !== 'string') return null
    const declared = ((entry.credential_refs ?? {}) as Record<string, string | undefined>)[slot]
    if (!declared && (ROUTE_MOUNTED.has(entry.platform) || !secretSlotsOf(entry.platform).includes(slot))) {
      return null
    }
    const seam = host
    if (!seam) throw new Error('credential store unavailable')
    return seam.resolveCredential(declared ?? secretRef(instanceId, slot))
  }

  /** Store one slot's secret through the host's credential store. The
   *  reference is taken exactly as a write declares it, so a value cannot land
   *  under a name no adapter reads. */
  async setCredential(instanceId: string, slot: string, value: string): Promise<void> {
    const ref = await this.credentialRef(instanceId, slot)
    if (!ref) throw new Error(`instance "${instanceId}" has no "${slot}" credential slot`)
    const seam = host
    if (!seam) throw new Error('credential store unavailable')
    await seam.setCredential(ref, value)
    credentialPresenceCache.delete(ref)
  }

  /** Reset one gateway conversation: drop the instance's binding, so the next
   *  inbound message creates a session through dsh's own seam and binds that.
   *  dsh has no session reset — its log is append-only and its delete is a
   *  one-way archive — so starting over IS a new session, and nothing here
   *  archives: the conversation an operator started over from stays listed. */
  async resetSession(instanceId: string): Promise<{ ok: boolean; error?: string }> {
    return (await writeSessionBinding(instanceId, null))
      ? { ok: true }
      : { ok: false, error: `instance "${instanceId}" not configured` }
  }

  /** The instance and inbound message a session's in-flight gateway turn
   *  belongs to — the same claim the park relay asks (parks.ts's `activeTurn`),
   *  published for every other surface that has to know where a conversation is
   *  happening: the window's voice, the console, a command line. Undefined for
   *  a session no chat is driving — the console, a cron job. */
  turnTargetOf(sessionId: string): { instanceId: string; source: SessionSource } | undefined {
    return turnTargetOf(sessionId)
  }

  /** The instance, chat and sender a session's in-flight gateway turn belongs
   *  to — what the `/voice` command resolves before it reads or writes a mode,
   *  and who `/voice channel` joins for. Undefined for a session no chat is
   *  driving: the console, a cron job. */
  voiceTargetOf(sessionId: string): VoiceTarget | undefined {
    const turn = this.turnTargetOf(sessionId)
    if (!turn) return undefined
    return {
      instanceId: turn.instanceId,
      source: turn.source,
      chatId: turn.source.chatId,
      ...(turn.source.userId ? { userId: turn.source.userId } : {}),
      ...(turn.source.guildId ? { guildId: turn.source.guildId } : {}),
      // The help block promises live voice channels only where the adapter has
      // them (run_voice.py:705 asks the adapter the same way).
      supportsVoiceChannel: adapters.get(turn.instanceId)?.joinVoiceChannel !== undefined,
    }
  }

  /** Join the voice channel the chat's caller is sitting in, answering with
   *  the text that chat gets (run_voice.py:139 `_handle_voice_channel_join`).
   *  `ok` is false only for a failed handshake — every other answer, including
   *  "you are not in a channel", is a reply, not an error. */
  async voiceChannelJoin(
    instanceId: string,
    chatId: string,
    userId?: string,
    guildId?: string,
  ): Promise<{ ok: boolean; text: string }> {
    const adapter = adapters.get(instanceId)
    if (!adapter?.joinVoiceChannel || !adapter.getUserVoiceChannel) {
      return { ok: true, text: 'Voice channels are not supported on this platform.' }
    }
    if (!guildId || !userId) return { ok: true, text: 'This command only works in a Discord server.' }
    const channel = await adapter.getUserVoiceChannel(guildId, userId)
    if (!channel) return { ok: true, text: 'You need to be in a voice channel first.' }
    // Wired before the join, the way hermes does it, so state the connection
    // may raise right after it exists is already answerable (run_voice.py:149).
    adapter.voiceModeGetter = chat => voiceModeOf(instanceId, chat)
    adapter.onVoiceDisconnect = (chat) => {
      void writeVoiceMode(instanceId, chat, 'off').catch((e: unknown) => {
        log.warn({ err: errorMessage(e), instance: instanceId }, 'voice mode clear after timeout failed')
      })
    }
    const joined = await adapter.joinVoiceChannel(guildId, channel.id, chatId)
    if (!joined) {
      return { ok: false, text: 'Failed to join voice channel. Check bot permissions (Connect + Speak).' }
    }
    // Speaking every reply is the point of being in the channel; hermes sets
    // the same mode on a successful join (run_voice.py:175).
    await writeVoiceMode(instanceId, chatId, 'all')
    return {
      ok: true,
      text: `Joined voice channel **${channel.name}**.\nI'll speak my replies here. Use /voice leave to disconnect.`,
    }
  }

  /** Leave the voice channel the chat's instance is in (run_voice.py:180). */
  async voiceChannelLeave(instanceId: string, chatId: string, guildId?: string): Promise<{ ok: boolean; text: string }> {
    const adapter = adapters.get(instanceId)
    if (!guildId || !adapter?.leaveVoiceChannel || !adapter.isInVoiceChannel?.(guildId)) {
      return { ok: true, text: 'Not in a voice channel.' }
    }
    // State is cleared whether or not the disconnect itself threw, so the chat
    // is never left believing it is in a channel it is not in.
    await adapter.leaveVoiceChannel(guildId).catch((e: unknown) => {
      log.warn({ err: errorMessage(e), instance: instanceId }, 'leaving the voice channel threw')
    })
    await writeVoiceMode(instanceId, chatId, 'off')
    return { ok: true, text: 'Left voice channel.' }
  }

  /** Who is in the instance's voice channel, for `/voice status`
   *  (slash_commands.py:683). Undefined when it is in none. */
  async voiceChannelInfo(instanceId: string, guildId?: string): Promise<VoiceChannelInfo | undefined> {
    if (!guildId) return undefined
    return adapters.get(instanceId)?.getVoiceChannelInfo?.(guildId)
  }

  /** The mode one chat's `/voice` last set, or undefined while it has none and
   *  the `auto_tts` config default decides. */
  async voiceModeOf(instanceId: string, chatId: string): Promise<VoiceMode | undefined> {
    return voiceModeOf(instanceId, chatId)
  }

  /** Set one chat's `/voice` mode (Hermes `_apply_voice_mode`). False for an
   *  instance the config file lacks. */
  async setVoiceMode(instanceId: string, chatId: string, mode: VoiceMode): Promise<{ ok: boolean; error?: string }> {
    return (await writeVoiceMode(instanceId, chatId, mode))
      ? { ok: true }
      : { ok: false, error: `instance "${instanceId}" not configured` }
  }

  /** Push a message into an instance's conversation, without an inbound
   *  message to answer — the same delivery path (and retry policy) every
   *  reply takes, media references included where the adapter carries files.
   *  Defaults to the chat the instance last talked to, else its configured
   *  home channel; `chatId` names another chat of the instance. */
  async send(instanceId: string, content: string, chatId?: string): Promise<SendResult> {
    const adapter = adapters.get(instanceId)
    if (!adapter) {
      bumpMetric(instanceId, 'failed')
      return { success: false, error: `instance "${instanceId}" not connected` }
    }
    const cfg = (await loadGatewayConfig()).platforms[instanceId]
    const chat = chatId ?? lastChat.get(instanceId) ?? cfg?.lastChatId ?? cfg?.homeChannel?.chatId
    if (!chat) {
      bumpMetric(instanceId, 'failed')
      return { success: false, error: `no chat id + no home channel for "${instanceId}"` }
    }
    // One content field, hermes' shape (send_message_tool.py:755): the text and
    // its media references are the whole message. A voice message is an audio
    // reference here, never a second text to speak — speaking a reply is the
    // `/voice` / auto-TTS policy, never a per-send field.
    const { media, remainder } = extractMedia(adapter, content)
    if (remainder.trim()) {
      const sent = await adapter.send(chat, remainder)
      if (!sent.success) return sent
    }
    await deliverMedia(adapter, chat, media)
    return { success: true }
  }

  /** Full inbound round-trip: dispatch to the agent, deliver the reply to
   *  the origin chat (webhook/feishu adapter handleInbound parity). */
  async inbound(source: SessionSource, text: string, attachments?: InboundAttachment[]): Promise<string | null> {
    const msg: InboundMessage = { source, text, ...(attachments?.length ? { attachments } : {}) }
    const sink = streamSink(msg)
    const reply = await dispatchInbound(msg, sink.onDelta)
    if (!reply) return null
    await deliverReply(msg, reply, sink)
    return reply
  }

  /** Generic webhook POST handler — builds the configured webhook router and
   *  lets it match the incoming path (HMAC + prompt template + dispatch). */
  async handleWebhook(request: Request): Promise<Response> {
    return handleWebhookRequest(request)
  }

  /** Feishu callback handler. Unverifiable callbacks are refused before
   *  anything else runs — the endpoint is public, and a challenge echoed back
   *  to a stranger is endpoint control handed out for free. Then the URL
   *  verification challenge answers, and text/image/file messages dispatch
   *  inbound fire-and-forget (immediate 200 ack); media bytes ride the
   *  message-resource API (image/file key). `instanceId` names the instance
   *  the callback URL belongs to; a setup with exactly one feishu instance
   *  resolves it without one. */
  async handleFeishu(request: Request, instanceId?: string): Promise<Response> {
    const raw = await request.text()
    let body: {
      type?: string
      challenge?: string
      event?: {
        message?: {
          message_type?: string
          chat_id?: string
          message_id?: string
          content?: string | { text?: string; image_key?: string; file_key?: string }
        }
        sender?: { sender_id?: { open_id?: string } }
      }
    }
    try {
      body = JSON.parse(raw) as typeof body
    } catch {
      return Response.json({ code: 400, msg: 'invalid json' }, { status: 400 })
    }
    const target = await resolveFeishuInstance(instanceId)
    const verifier = target ? getAdapter(target) : undefined
    if (!target || !verifier?.verifyCallback?.(request.headers, raw, body)) {
      log.warn({ instance: target }, 'feishu callback refused — unverifiable')
      return Response.json({ code: 401, msg: 'unauthorized' }, { status: 401 })
    }
    if (body.type === 'url_verification' && body.challenge) return Response.json({ challenge: body.challenge })
    const event = body.event
    const msg = event?.message
    const MEDIA_TYPES = ['image', 'file', 'audio', 'media']
    if (msg?.chat_id && (msg.message_type === 'text' || MEDIA_TYPES.includes(msg.message_type ?? ''))) {
      const content =
        typeof msg.content === 'string'
          ? (JSON.parse(msg.content) as { text?: string; image_key?: string; file_key?: string })
          : msg.content
      const source: SessionSource = {
        platform: target,
        chatId: msg.chat_id,
        userId: event?.sender?.sender_id?.open_id,
      }
      if (msg.message_type === 'text') {
        const text = (content?.text ?? '').trim()
        if (text) {
          void this.inbound(source, text).catch((e: unknown) => {
            log.error({ err: errorMessage(e), chatId: source.chatId }, 'feishu inbound failed') },
          )
        }
      } else if (msg.message_id) {
        // image → {image_key}, file/audio/media → {file_key}; the byte download
        // is best-effort, a key-only placeholder stays on failure. The message
        // type names the kind the prompt sees (adapter.py:3624 routing, reversed).
        const messageId = msg.message_id
        const key = content?.image_key ?? content?.file_key
        const image = msg.message_type === 'image'
        const kind: InboundAttachment['kind'] =
          image ? 'image' : msg.message_type === 'audio' ? 'voice' : msg.message_type === 'media' ? 'video' : 'file'
        if (key) {
          void (async () => {
            const adapter = getAdapter(target) as
              | {
                pullResource?(
                  messageId: string,
                  fileKey: string,
                  image: boolean
                ): Promise<{ data: Buffer; mediaType?: string } | undefined>
              }
              | undefined
            const res = (await adapter?.pullResource?.(messageId, key, image)) ?? undefined
            const attachment: InboundAttachment =
              res && res.data.length && res.data.length <= MAX_MEDIA_BYTES
                ? {
                  kind,
                  name: key,
                  ...(res.mediaType ? { mediaType: res.mediaType } : {}),
                  data: res.data.toString('base64'),
                }
                : { kind, name: key }
            await this.inbound(source, '', [attachment])
          })().catch((e: unknown) => { log.error({ err: errorMessage(e), chatId: source.chatId }, 'feishu media inbound failed') })
        }
      }
    }
    return Response.json({ ok: true })
  }
}

/** Feishu instance a callback belongs to: the one the URL names, else the sole
 *  configured feishu instance. `undefined` when neither answers, so a callback
 *  no instance owns is refused rather than attributed to whichever is first. */
async function resolveFeishuInstance(instanceId?: string): Promise<string | undefined> {
  if (instanceId) return instanceId
  const cfg = await loadGatewayConfig()
  const ids = Object.entries(cfg.platforms)
    .filter(([, p]) => p?.platform === 'feishu')
    .map(([id]) => id)
  return ids.length === 1 ? ids[0] : undefined
}


// ── the surface the agent integration's adapter reads ──
// The dsh adapter installs the park mechanics on the engine's interaction
// waterfalls and logs its own lifecycle through the same ring the engine does.
export { gatewayConfigExists } from './config.js'
export { gatewayLogs, default as gatewayLogger } from './logger.js'
export type { GatewayLogEntry, RingLogger } from './logger.js'
export {
  approvalChoice,
  approvalPrompt,
  argsOf,
  gatewayInstanceOf,
  parkTargetOf,
  parkTimeoutOf,
  relay,
  relayQuestions,
  noteTurn,
  clearTurn,
  takeVerdict,
  turnTargetOf,
} from './parks.js'
export type { ApprovalOutcome, ParkAnswer, ParkQuestion, Relay } from './parks.js'
