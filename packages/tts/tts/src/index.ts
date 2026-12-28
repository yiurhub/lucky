import { Readable } from 'node:stream'
import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { getEffectiveProvider, getEffectiveProviders } from '@lucky/providers'
import { engineVoice } from './voices.js'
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
}

/** The `tts.synthesize` request body. The handler hands the parsed data
 *  straight through to the engine, which spreads it into the provider's
 *  request body — `voice` is always resolved before this point. */
export type TTSRequest = {
  text: string
  voice: string
  speed?: number
  volume?: number
  pitch?: number
}

// ── Edge TTS (special: node-edge-tts, no credentials) ──
const EDGE_TIMEOUT_MS = 60_000

/** Edge rate spelling: relative SSML percentage against the default rate. */
function edgeRate(speed: number | undefined): string {
  if (speed === undefined || !Number.isFinite(speed) || speed === 1) return 'default'
  const pct = Math.round((speed - 1) * 100)
  return `${pct >= 0 ? '+' : ''}${pct}%`
}

/** Node's streams own the async-iterator bridging, abort and cancel teardown. */
function asyncAudioToWeb(source: AsyncIterable<unknown>, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const stream = Readable.from(source as AsyncIterable<Uint8Array>, { objectMode: false, signal })
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>
}

class EdgeTTSEngine implements TTSEngine {
  readonly id = 'edge'
  readonly displayName = 'Microsoft Edge TTS'
  constructor(readonly pcm?: PcmConfig) {}
  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const { EdgeTTS } = await import('node-edge-tts')
    const tts = new EdgeTTS({
      voice: data.voice,
      lang: data.voice.split('-').slice(0, 2).join('-') || 'zh-CN',
      outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
      rate: edgeRate(data.speed),
      timeout: EDGE_TIMEOUT_MS,
    })
    return asyncAudioToWeb(tts.streamAudio(data.text), signal)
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
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置 (请在 Providers 设置中配置该提供商的 API Key)`)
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
    for (const k of [...this.engines.keys()]) this.engines.delete(k)

    this.register(new EdgeTTSEngine(engineStream('edge'))) // id === "edge"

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
