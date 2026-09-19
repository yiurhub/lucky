import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { getEffectiveProvider, getEffectiveProviders } from '@lucky/providers/providers.js'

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
  synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
}

/** The /api/v1/tts request body. The route hands the parsed data
 *  straight through to the engine. The index signature carries the
 *  renderer's preset extras (voice_setting, audio_setting, …) through
 *  to the provider — the engine spreads the whole object. */
export type TTSRequest = {
  text: string
  voice: string
  speed?: number
  volume?: number
  pitch?: number
  [key: string]: unknown
}

// ── Edge TTS (special: msedge-tts npm package, no credentials) ──
class EdgeTTSEngine implements TTSEngine {
  readonly id = 'edge'
  readonly displayName = 'Microsoft Edge TTS'
  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts')
    const tts = new MsEdgeTTS()
    await tts.setMetadata(data.voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    const rate = data.speed ? `${Math.round((data.speed - 1) * 100)}%` : undefined
    const { audioStream } = tts.toStream(data.text, { rate })
    return nodeReadableToWeb(audioStream, signal)
  }
}

// ── Generic HTTP TTS engine ─────────────────────────────────────────────
//
// One engine class for every HTTP-based TTS provider. The body sent
// to the provider is built from the request primitives; `model` is
// auto-injected at the top level from the model's id (config-driven,
// not a user preference). Backend supplies no default body — the
// renderer is the source of truth for the provider request shape.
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

    const body: Record<string, unknown> = { ...data }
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

/** Wrap a Node Readable so the route can stream it to the client without
 *  buffering. Honors AbortSignal on the controller side — cancelling the
 *  upstream HTTP request tears down the source stream too. */
function nodeReadableToWeb(node: NodeJS.ReadableStream, signal?: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      node.on('data', (chunk: Buffer | string) => {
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
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
      node.on('error', (e) => {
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
    cancel() {
      (node as unknown as { destroy?: () => void }).destroy?.()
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
      return {
        id: e.id,
        displayName: e.displayName,
        providerId,
        modelId: slash > 0 ? e.id.slice(slash + 1) : e.id,
        url: e.url,
      }
    })
  }

  /** Rebuild: config-driven. Registers edge (magic, no creds) plus one
   *  GenericHttpTTSEngine per TTS model in any provider (seed + local).
   *  Engine ids are always the full "provider/modelId" (or "edge"). */
  rebuild() {
    for (const k of [...this.engines.keys()]) this.engines.delete(k)

    this.register(new EdgeTTSEngine()) // id === "edge"

    for (const [providerId, provider] of Object.entries(getEffectiveProviders())) {
      const ttsModels = provider.models.filter(m => m.input.includes('tts') && m.url)
      for (const model of ttsModels) {
        const url = model.url
        if (!url) continue
        const engineId = `${providerId}/${model.id}`
        this.register(new GenericHttpTTSEngine(engineId, providerId, model.id, url))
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
}
