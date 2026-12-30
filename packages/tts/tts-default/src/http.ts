import { getEffectiveProvider } from '@lucky/providers'
import { enginePreset } from '@lucky/tts'
import { engineStream, type PcmConfig } from '@lucky/tts/pcm.js'
import type { TTSEngine, TTSEngineSpec, TTSContext, TTSProvider, TTSRequest } from '@lucky/tts'

/** A template's `:name` placeholders filled from `vars`. A whole-string
 *  placeholder keeps the value's type; a substring one is stringified; an
 *  unknown name stays as written so a typo surfaces at the provider. */
export function substituteTemplate(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === 'string') {
    const whole = /^:(\w+)$/.exec(template)
    if (whole) {
      const value = vars[whole[1]]
      return value === undefined ? template : value
    }
    return template.replace(/:(\w+)/g, (placeholder, name: string) => {
      const value = vars[name]
      if (value === undefined) return placeholder
      return typeof value === 'string' ? value : JSON.stringify(value)
    })
  }
  if (Array.isArray(template)) return template.map(item => substituteTemplate(item, vars))
  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(template)) out[key] = substituteTemplate(value, vars)
    return out
  }
  return template
}

/** Walk the common JSON envelope shapes for a hex audio field. */
export function pickAudio(json: Record<string, unknown>): unknown {
  const outer = json.data as Record<string, unknown> | undefined
  if (outer && typeof outer === 'object') {
    const inner = outer.data as Record<string, unknown> | undefined
    if (inner && typeof inner === 'object' && typeof inner.audio === 'string') return inner.audio
    if (typeof outer.audio === 'string') return outer.audio
  }
  if (typeof json.audio === 'string') return json.audio
  return undefined
}

/** Hex string → Uint8Array. */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** JSON options for an HTTP engine descriptor (`defaults.tts.engines[id].options`). */
export interface HttpTTSEngineOptions {
  /** Request body template; overrides `defaults.tts.enginePresets[id]`. */
  preset?: Record<string, unknown>
  /** Dot-separated field path to the audio payload in a JSON response. */
  audioPath?: string
  /** Encoding of the payload at `audioPath`; default `hex`. */
  audioEncoding?: 'hex' | 'base64'
}

function parseHttpOptions(raw: unknown): HttpTTSEngineOptions {
  if (raw === undefined) return {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('HTTP TTS engine options must be a JSON object')
  }
  const source = raw as Record<string, unknown>
  const options: HttpTTSEngineOptions = {}
  if (source.preset !== undefined) {
    if (source.preset === null || typeof source.preset !== 'object' || Array.isArray(source.preset)) {
      throw new Error('HTTP TTS engine option preset must be a JSON object')
    }
    options.preset = source.preset as Record<string, unknown>
  }
  if (source.audioPath !== undefined) {
    if (typeof source.audioPath !== 'string' || source.audioPath.trim() === '') {
      throw new Error('HTTP TTS engine option audioPath must be a non-empty string')
    }
    options.audioPath = source.audioPath
  }
  if (source.audioEncoding !== undefined) {
    if (source.audioEncoding !== 'hex' && source.audioEncoding !== 'base64') {
      throw new Error('HTTP TTS engine option audioEncoding must be "hex" or "base64"')
    }
    options.audioEncoding = source.audioEncoding
  }
  return options
}

function valueAtPath(value: unknown, path: string): unknown {
  let current = value
  for (const key of path.split('.')) {
    if (key === '') continue
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

function singleChunk(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

/** One HTTP provider engine. The key is read from the effective provider store
 *  on every synthesis; the URL comes from the descriptor or model row. */
class GenericHttpTTSEngine implements TTSEngine {
  readonly displayName: string
  readonly url: string

  constructor(
    readonly id: string,
    private readonly providerId: string,
    private readonly modelId: string,
    url: string,
    private readonly options: HttpTTSEngineOptions,
    readonly pcm?: PcmConfig,
    displayName?: string,
  ) {
    this.displayName = displayName ?? `${providerId}/${modelId}`
    this.url = url
  }

  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const provider = getEffectiveProvider(this.providerId)
    const apiKey = provider?.apiKey
    if (!apiKey || apiKey === 'your-api-key') {
      throw new Error(`TTS ${this.providerId}: provider apiKey 未配置 (请在 Providers 设置中配置该提供商的 API Key)`)
    }

    const preset = this.options.preset ?? enginePreset(this.id)
    const body: Record<string, unknown> = preset
      ? { ...(substituteTemplate(preset, data) as object), ...data }
      : { ...data }
    body.model = this.modelId

    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) throw new Error(`TTS ${this.providerId} ${this.modelId} ${res.status}: ${await res.text()}`)

    const ct = res.headers.get('content-type') ?? ''
    if (ct.startsWith('audio/')) {
      if (!res.body) throw new Error(`TTS ${this.providerId}: empty response body`)
      return res.body
    }
    const buf = new Uint8Array(await res.arrayBuffer())
    if (this.options.audioPath !== undefined) {
      let json: unknown
      try {
        json = JSON.parse(new TextDecoder().decode(buf))
      } catch (e) {
        throw new Error(`TTS ${this.providerId} ${this.modelId}: response is not JSON`, { cause: e })
      }
      const audio = valueAtPath(json, this.options.audioPath)
      if (typeof audio !== 'string') {
        throw new Error(`TTS ${this.providerId} ${this.modelId}: response has no audio at "${this.options.audioPath}"`)
      }
      return singleChunk(this.options.audioEncoding === 'base64' ? Buffer.from(audio, 'base64') : hexToBytes(audio))
    }
    try {
      const json = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>
      const audio = pickAudio(json)
      if (typeof audio === 'string') return singleChunk(hexToBytes(audio))
    } catch {
      /* not JSON — fall through to raw bytes */
    }
    return singleChunk(buf)
  }
}

function createHttpEngine(spec: TTSEngineSpec, context: TTSContext): TTSEngine {
  const slash = spec.id.indexOf('/')
  const providerId = slash > 0 ? spec.id.slice(0, slash) : spec.id
  const modelId = slash > 0 ? spec.id.slice(slash + 1) : spec.id
  const url = spec.url ?? context.providers[providerId]?.models.find(m => m.id === modelId)?.url
  if (!url) throw new Error(`TTS engine "${spec.id}": missing url`)
  return new GenericHttpTTSEngine(
    spec.id,
    providerId,
    modelId,
    url,
    parseHttpOptions(spec.options),
    engineStream(spec.id),
    spec.displayName,
  )
}

/** Generic HTTP provider channel: discovers every TTS-capable provider model
 *  and builds explicitly configured `http` descriptors from JSON. */
export const httpTtsProvider: TTSProvider = {
  id: 'http',
  discover(context: TTSContext): readonly TTSEngineSpec[] {
    const specs: TTSEngineSpec[] = []
    for (const [providerId, provider] of Object.entries(context.providers)) {
      for (const model of provider.models) {
        if (!model.input.includes('tts') || !model.url) continue
        specs.push({
          id: `${providerId}/${model.id}`,
          provider: 'http',
          url: model.url,
        })
      }
    }
    return specs
  },
  createEngine(spec, context) {
    return createHttpEngine(spec, context)
  },
}
