import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { getEffectiveProvider, getEffectiveProviders } from '@lucky/providers'
import { engineVoice, voicesFor } from './voices.js'
import { engineStream, type PcmConfig } from './pcm.js'
import { loadConfig } from '@lucky/settings/store.js'

/** One engine's preset: the request-body template it posts to its provider,
 *  from `defaults.tts.enginePresets`. Undefined when it has none and the flat
 *  `{ text, voice, … }` body is what goes out. */
export function enginePreset(engineId: string): Record<string, unknown> | undefined {
  return loadConfig().defaults.tts.enginePresets?.[engineId]
}

/** A template's `:name` placeholders filled from `vars`. A whole-string
 *  placeholder keeps the value's own type (`":speed"` stays a number, so the
 *  provider gets JSON's number and not its string), a substring one is
 *  stringified, and a name with no value is left as written — a typo then
 *  shows up in the provider's own error instead of going out blank. */
function substitute(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === 'string') {
    const whole = /^:(\w+)$/.exec(template)
    if (whole) {
      const value = vars[whole[1]]
      return value === undefined ? template : value
    }
    return template.replace(/:(\w+)/g, (placeholder, name: string) => {
      const value = vars[name]
      if (value === undefined) return placeholder
      // Anything that is not a string is JSON-encoded, so a number reaches the
      // provider as a number and an object as the object it is.
      return typeof value === 'string' ? value : JSON.stringify(value)
    })
  }
  if (Array.isArray(template)) return template.map(item => substitute(item, vars))
  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(template)) out[key] = substitute(value, vars)
    return out
  }
  return template
}

const log = createLogger('tts')

/** TTS engine contract — return a ReadableStream of audio bytes, not a
 *  fully-buffered ArrayBuffer. The route pipes the stream straight to
 *  the HTTP response, so the first bytes reach the renderer before the
 *  synthesis finishes. Streaming keeps peak memory flat regardless of
 *  text length and avoids the multi-MB allocation that the previous
 *  `Buffer.concat(chunks)` did per request. */
export interface TTSEngine {
  readonly id: string
  readonly displayName: string
  readonly url?: string
  /** Set when this engine's row streams PCM: the mode and the format its
   *  bytes end up in (`@lucky/tts/pcm.js`). Absent = whole-decode delivery. */
  readonly pcm?: PcmConfig
  synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
  /** Release long-lived connections (a registry rebuild replaced this engine). */
  dispose?(): void
}

/** The /api/v1/tts request body. The route hands the parsed data
 *  straight through to the engine, which spreads it into the provider's
 *  request body — `voice` is always resolved before this point. */
export type TTSRequest = {
  text: string
  voice: string
  speed?: number
  volume?: number
  pitch?: number
}

// ── Edge TTS (special: msedge-tts npm package, no credentials) ──
interface EdgeClient {
  setMetadata(voice: string, format: unknown): Promise<void>
  toStream(input: string, options?: { rate?: string }): { audioStream: NodeJS.ReadableStream }
  close(): void
}

class EdgeTTSEngine implements TTSEngine {
  readonly id = 'edge'
  readonly displayName = 'Microsoft Edge TTS'
  pcm?: PcmConfig
  private clients = new Map<string, Promise<EdgeClient>>()
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined
  private warmRetryTimer: ReturnType<typeof setTimeout> | undefined
  private touching = false
  private disposed = false
  constructor(pcm?: PcmConfig) {
    this.pcm = pcm
    // Open the configured voice's read-aloud socket while the app idles and
    // keep it warm: the first TLS/WSS handshake to Microsoft can take seconds
    // or drop when idle, while a connected socket makes each sentence
    // sub-second. The socket is pinged so it survives between turns.
    this.keepAlive()
    this.keepAliveTimer = setInterval(() => { this.keepAlive() }, 15_000)
    this.keepAliveTimer.unref()
  }

  /** Make sure the configured voice has an open socket (reconnecting when it
   *  closed) and ping it to reset the endpoint's idle timeout. */
  warm(): void {
    this.keepAlive()
  }

  private keepAlive(): void {
    if (this.disposed || this.touching) return
    if (this.warmRetryTimer !== undefined) {
      clearTimeout(this.warmRetryTimer)
      this.warmRetryTimer = undefined
    }
    const voice = engineVoice('edge') || voicesFor('edge')[0]?.id
    if (!voice) return
    this.touching = true
    void this.ready(voice).then((client) => {
      const socket = (client as unknown as {
        _ws?: { readyState?: number; ping?: () => void }
      })._ws
      if (socket?.readyState === 1) socket.ping?.()
    }, () => {
      if (this.disposed) return
      this.warmRetryTimer = setTimeout(() => { this.keepAlive() }, 2_000)
      this.warmRetryTimer.unref()
    }).finally(() => { this.touching = false })
  }

  private client(voice: string): Promise<EdgeClient> {
    const cached = this.clients.get(voice)
    if (cached) return cached
    const pending = (async () => {
      const { MsEdgeTTS } = await import('msedge-tts')
      return new MsEdgeTTS({ connectionTimeoutMs: 30_000, synthesisTimeoutMs: 30_000 }) as unknown as EdgeClient
    })()
    this.clients.set(voice, pending)
    pending.catch(() => {
      if (this.clients.get(voice) === pending) this.clients.delete(voice)
    })
    return pending
  }

  /** One client per voice, reused across turns: `setMetadata` backs off to
   *  nothing while its socket is open and reconnects it when closed. */
  private async ready(voice: string): Promise<EdgeClient> {
    const { OUTPUT_FORMAT } = await import('msedge-tts')
    const client = await this.client(voice)
    await client.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    return client
  }

  private evict(voice: string, client: EdgeClient): void {
    const cached = this.clients.get(voice)
    if (!cached) return
    void cached.then((current) => {
      if (current !== client) return
      this.clients.delete(voice)
      this.keepAlive()
    }, () => undefined)
  }

  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const client = await this.ready(data.voice)
    const rate = data.speed ? `${Math.round((data.speed - 1) * 100)}%` : undefined
    // An absent rate must be an absent KEY: `toStream` spreads its options over
    // the package's own defaults, so `{ rate: undefined }` would overwrite the
    // default with a hole and the SSML would go out as `rate="undefined"` —
    // which Microsoft answers by dropping the socket before `turn.end`.
    let audioStream: NodeJS.ReadableStream
    try {
      ({ audioStream } = client.toStream(data.text, rate === undefined ? {} : { rate }))
    } catch (e) {
      this.evict(data.voice, client)
      throw e
    }
    audioStream.once('error', () => { this.evict(data.voice, client) })
    return nodeReadableToWeb(audioStream, signal)
  }

  dispose(): void {
    this.disposed = true
    if (this.keepAliveTimer !== undefined) clearInterval(this.keepAliveTimer)
    this.keepAliveTimer = undefined
    if (this.warmRetryTimer !== undefined) clearTimeout(this.warmRetryTimer)
    this.warmRetryTimer = undefined
    for (const pending of this.clients.values()) {
      void pending.then((client) => { client.close() }, () => undefined)
    }
    this.clients.clear()
  }
}

// ── Generic HTTP TTS engine ─────────────────────────────────────────────
//
// One engine class for every HTTP-based TTS provider. The body sent
// to the provider is built from the request primitives; `model` is
// auto-injected at the top level from the model's id.
//
// Response extraction walks common JSON envelope shapes for hex audio
// payloads. The route streams chunks as they arrive; JSON extraction
// still has to buffer once (the whole body) but the rest of the path
// doesn't pay for it again.
class GenericHttpTTSEngine implements TTSEngine {
  readonly displayName: string
  readonly url: string

  constructor(
    readonly id: string,
    private providerId: string,
    private modelId: string,
    url: string,
    readonly pcm?: PcmConfig,
  ) {
    this.displayName = `${providerId}/${modelId}`
    this.url = url
  }

  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const provider = getEffectiveProvider(this.providerId)
    const apiKey = provider?.apiKey
    if (!apiKey || apiKey === 'your-api-key') {
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)`)
    }

    // The engine's preset shapes the request when it has one: the template's
    // `:text` / `:voice` / `:speed` / `:volume` / `:pitch` are filled from the
    // resolved request, and the flat values ride along at the top level the way
    // the renderer used to send them (a provider reading either shape finds it).
    const preset = enginePreset(this.id)
    const body: Record<string, unknown> = preset ? { ...(substitute(preset, data) as object), ...data } : { ...data }
    body.model = this.modelId

    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) throw new Error(`TTS ${this.providerId} ${this.modelId} ${res.status}: ${await res.text()}`)

    // For audio/* responses, pass the response body straight through —
    // fetch's body is already a ReadableStream<Uint8Array>. For JSON
    // envelopes, buffer once (small), decode, then re-emit as a
    // single-chunk stream.
    const ct = res.headers.get('content-type') ?? ''
    if (ct.startsWith('audio/')) {
      if (!res.body) throw new Error(`TTS ${this.providerId}: empty response body`)
      return res.body
    }
    const buf = new Uint8Array(await res.arrayBuffer())
    try {
      const json = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>
      const audio = pickAudio(json)
      if (typeof audio === 'string') {
        const out = hexToBytes(audio)
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(out)
            controller.close()
          },
        })
      }
    } catch {
      /* not JSON — fall through */
    }
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(buf)
        controller.close()
      },
    })
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

/** How long a synthesis may produce nothing before it counts as dead. A
 *  provider streams continuously while it works, so this much silence is a
 *  stall — and a response that never ends hangs every client reading it. */
const STALL_MS = 15_000

/** Wrap a Node Readable so the route can stream it to the client without
 *  buffering. Honors AbortSignal on the controller side — cancelling the
 *  upstream HTTP request tears down the source stream too. */
function nodeReadableToWeb(node: NodeJS.ReadableStream, signal?: AbortSignal): ReadableStream<Uint8Array> {
  // Outside `start()` so `cancel()` can clear it: a consumer that walks away
  // cancels the source, and a deadline left armed would then fire into a
  // stream nobody is reading.
  let stall: ReturnType<typeof setTimeout> | undefined
  const clearStall = (): void => {
    if (stall !== undefined) clearTimeout(stall)
    stall = undefined
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      /** Arm (or re-arm) the deadline: any byte of audio restarts it. */
      const armStall = (): void => {
        clearStall()
        stall = setTimeout(() => {
          // msedge-tts can leave the socket open without ever sending
          // `turn.end`. Nothing downstream can tell that apart from a slow
          // synthesis, so the source is destroyed and the response ends.
          log.warn('audio stream stalled mid-synthesis')
          ;(node as unknown as { destroy?: () => void }).destroy?.()
          try {
            controller.error(new Error('audio stream stalled'))
          } catch {
            /* already closed */
          }
        }, STALL_MS)
      }
      armStall()
      node.on('data', (chunk: Buffer | string) => {
        armStall()
        const u8 =
          typeof chunk === 'string'
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        try {
          controller.enqueue(u8)
        } catch {
          /* closed */
        }
      })
      node.on('end', () => {
        clearStall()
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
      node.on('error', (e) => {
        clearStall()
        // The response headers are already out by now, so the client sees an
        // aborted transfer and no status can say why — the log is the only
        // place a mid-stream failure is visible.
        log.warn({ err: errorMessage(e) }, 'audio stream failed mid-synthesis')
        try {
          controller.error(e)
        } catch {
          /* already closed */
        }
      })
      if (signal) {
        const onAbort = (): void => {
          (node as unknown as { destroy?: () => void }).destroy?.()
          try {
            controller.error(new Error('aborted'))
          } catch {
            /* already closed */
          }
        }
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    },
    cancel: () => {
      clearStall()
      ;(node as unknown as { destroy?: () => void }).destroy?.()
    },
  })
}

/** Hex string → Uint8Array. */
function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** Walk the most common JSON envelope shapes for a hex audio field. */
function pickAudio(json: Record<string, unknown>): unknown {
  const outer = json.data as Record<string, unknown> | undefined
  if (outer && typeof outer === 'object') {
    const inner = outer.data as Record<string, unknown> | undefined
    if (inner && typeof inner === 'object' && typeof inner.audio === 'string') return inner.audio
    if (typeof outer.audio === 'string') return outer.audio
  }
  if (typeof json.audio === 'string') return json.audio
  return undefined
}

// ── Registry ────────────────────────────────────────────────────────────

class TTSService {
  private engines = new Map<string, TTSEngine>()
  /** One long-lived Edge engine: its warmed socket must survive config and
   *  provider rebuilds instead of reconnecting on every settings write. */
  private edgeEngine: EdgeTTSEngine | undefined

  register(e: TTSEngine) {
    this.engines.set(e.id, e)
  }
  getEngine(id: string) {
    return this.engines.get(id)
  }
  listEngines() {
    return [...this.engines.values()].map((e) => {
      const slash = e.id.indexOf('/')
      const providerId = slash > 0 ? e.id.slice(0, slash) : e.id
      const voice = engineVoice(e.id)
      const preset = enginePreset(e.id)
      return {
        id: e.id,
        displayName: e.displayName,
        providerId,
        modelId: slash > 0 ? e.id.slice(slash + 1) : e.id,
        url: e.url,
        ...(voice ? { voice } : {}),
        ...(preset ? { preset } : {}),
        // The streaming row's three fields, with the defaults the response
        // header will carry — a consumer reads the real format here.
        ...(e.pcm ? { stream: e.pcm.mode, rate: e.pcm.rate, channels: e.pcm.channels } : {}),
      }
    })
  }

  /** Rebuild: config-driven. Registers edge (magic, no creds) plus one
   *  GenericHttpTTSEngine per TTS model in any provider (seed + local).
   *  Engine ids are always the full "provider/modelId" (or "edge"). */
  rebuild() {
    for (const [id, engine] of this.engines) {
      if (id === 'edge') continue
      engine.dispose?.()
    }
    for (const k of [...this.engines.keys()]) this.engines.delete(k)

    if (this.edgeEngine === undefined) this.edgeEngine = new EdgeTTSEngine(engineStream('edge'))
    else this.edgeEngine.pcm = engineStream('edge')
    this.register(this.edgeEngine) // id === "edge"
    this.edgeEngine.warm()

    for (const [providerId, provider] of Object.entries(getEffectiveProviders())) {
      const ttsModels = provider.models.filter(m => m.input.includes('tts') && m.url)
      for (const model of ttsModels) {
        const url = model.url
        if (!url) continue
        const engineId = `${providerId}/${model.id}`
        this.register(new GenericHttpTTSEngine(engineId, providerId, model.id, url, engineStream(engineId)))
      }
    }
  }

  /** Synthesize via the given engine id. The route passes the
   *  parsed request data + the active engine id (config-driven);
   *  we forward straight to the engine, which knows how to unpack
   *  primitives + the pre-substituted body. */
  async synthesize(engineId: string, data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const resolved = this.engines.get(engineId)
    if (!resolved) throw new Error(`Unknown TTS engine: ${engineId}`)
    try {
      return await resolved.synthesize(data, signal)
    } catch (e) {
      log.error(`TTS ${engineId} failed: ${errorMessage(e)}`)
      throw e
    }
  }
}

export const ttsService = new TTSService()

export async function initTTS() {
  ttsService.rebuild()
  const { onConfigChange } = await import('@lucky/settings/store.js')
  onConfigChange(() => { ttsService.rebuild() })
  // Engines ARE a provider's tts models, and the provider store is written
  // through dsh's settings section — a config-file change never sees it, so
  // without this subscription a model added in the console stayed invisible
  // until a restart.
  const { onStoreChange } = await import('@lucky/providers')
  onStoreChange(() => { ttsService.rebuild() })
}
