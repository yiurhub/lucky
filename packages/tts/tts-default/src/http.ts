import { getEffectiveProvider } from '@lucky/providers'
import { enginePreset } from '@lucky/tts'
import { engineStream, type PcmConfig } from '@lucky/tts/pcm.js'
import { substituteTemplate, type TemplateVars } from '@lucky/tts/template.js'
import type { TTSEngine, TTSEngineSpec, TTSContext, TTSProvider, TTSRequest } from '@lucky/tts'

/** Hex string → Uint8Array. */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** How one HTTP engine reads its response body: raw audio bytes streamed
 *  through, or JSON with the audio string at a dot-separated path. */
export type HttpTtsResponse =
  | { readonly type: 'audio' }
  | { readonly type: 'json'; readonly path: string; readonly encoding: 'hex' | 'base64' }

/** JSON options for an HTTP engine descriptor (`defaults.tts.engines[id].options`). */
export interface HttpTTSEngineOptions {
  /** Request body template; overrides `defaults.tts.enginePresets[id]`. */
  preset?: unknown
  /** How the response is decoded; default streams the body bytes through. */
  response?: HttpTtsResponse
}

const OPTION_KEYS = new Set(['preset', 'response'])
const RESPONSE_KEYS = new Set(['type', 'path', 'encoding'])

function parseResponse(raw: unknown): HttpTtsResponse {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('HTTP TTS engine option response must be a JSON object')
  }
  const source = raw as Record<string, unknown>
  for (const key of Object.keys(source)) {
    if (!RESPONSE_KEYS.has(key)) {
      throw new Error(`HTTP TTS engine option response.${key} is not supported`)
    }
  }
  if (source.type === 'audio') return { type: 'audio' }
  if (source.type === 'json') {
    if (typeof source.path !== 'string' || source.path.trim() === '') {
      throw new Error('HTTP TTS engine option response.path must be a non-empty string')
    }
    if (source.encoding !== 'hex' && source.encoding !== 'base64') {
      throw new Error('HTTP TTS engine option response.encoding must be "hex" or "base64"')
    }
    return { type: 'json', path: source.path, encoding: source.encoding }
  }
  throw new Error('HTTP TTS engine option response.type must be "audio" or "json"')
}

function parseHttpOptions(raw: unknown): HttpTTSEngineOptions {
  if (raw === undefined) return {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('HTTP TTS engine options must be a JSON object')
  }
  const source = raw as Record<string, unknown>
  for (const key of Object.keys(source)) {
    if (!OPTION_KEYS.has(key)) {
      throw new Error(`HTTP TTS engine option "${key}" is not supported; allowed: preset, response`)
    }
  }
  const options: HttpTTSEngineOptions = {}
  if (source.preset !== undefined) {
    if (source.preset === null || typeof source.preset !== 'object') {
      throw new Error('HTTP TTS engine option preset must be a JSON object or array')
    }
    options.preset = source.preset
  }
  if (source.response !== undefined) options.response = parseResponse(source.response)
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

    const vars: TemplateVars = {
      text: data.text,
      voice: data.voice,
      model: this.modelId,
      ...(data.speed === undefined ? {} : { speed: data.speed }),
      ...(data.volume === undefined ? {} : { volume: data.volume }),
      ...(data.pitch === undefined ? {} : { pitch: data.pitch }),
    }
    const { model: _model, ...flatBody } = vars
    const template = this.options.preset ?? enginePreset(this.id)
    let body: unknown
    if (template === undefined) {
      body = flatBody
    } else {
      try {
        body = substituteTemplate(template, vars)
      } catch (e) {
        throw new Error(`TTS ${this.providerId} ${this.modelId}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
      }
    }

    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) throw new Error(`TTS ${this.providerId} ${this.modelId} ${res.status}: ${await res.text()}`)

    const response = this.options.response ?? { type: 'audio' }
    if (response.type === 'json') {
      const text = await res.text()
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch (e) {
        throw new Error(`TTS ${this.providerId} ${this.modelId}: response is not JSON`, { cause: e })
      }
      const audio = valueAtPath(json, response.path)
      if (typeof audio !== 'string') {
        throw new Error(`TTS ${this.providerId} ${this.modelId}: response has no audio at "${response.path}"`)
      }
      return singleChunk(response.encoding === 'base64' ? Buffer.from(audio, 'base64') : hexToBytes(audio))
    }
    if (!res.body) throw new Error(`TTS ${this.providerId}: empty response body`)
    return res.body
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
