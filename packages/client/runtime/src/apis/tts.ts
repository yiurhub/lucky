import { TTS_DEFAULTS } from '@lucky/contracts/app-config.js'
import { getApiBaseUrl, windowSessionId } from './base'
import { restGet, restWrite } from './rest'

export interface TTSStream {
  /** MIME from the response (audio/mpeg for the default provider). */
  contentType: string
  /** Encoded audio chunks as the backend ships them — the body is a
   *  chunked ReadableStream so the first bytes land before synthesis
   *  finishes. Consumers that can decode incrementally can wire
   *  straight to this; consumers that need a single buffer (Web Audio's
   *  decodeAudioData) read until the stream closes. */
  body: ReadableStream<Uint8Array>
}

/** Open the TTS stream. Substitutes the :text / :voice / :speed /
 *  :volume / :pitch placeholders inside the preset body, sends the
 *  result, and resolves as soon as the chunked response headers are in
 *  — `TTSStream.body` is a ReadableStream the caller reads at its own
 *  pace. Falls back to `TTS_DEFAULTS.ttsVoice` when the preset's
 *  voice is the `:voice` placeholder or empty. */
export async function tts(text: string, preset: Record<string, unknown>): Promise<TTSStream> {
  const base = await getApiBaseUrl()
  // The window's session, so the backend speaks through the engine that
  // session's persona card names (else the global one) — the same resolution
  // the gateway's voice replies get. Never forwarded to a provider.
  const sessionId = await windowSessionId()
  const fallbackVoice =
    typeof preset.voice === 'string' && preset.voice && preset.voice !== ':voice'
      ? preset.voice
      : TTS_DEFAULTS.ttsVoice
  const resolved = substitute(preset, {
    text,
    voice: fallbackVoice,
    speed: preset.speed,
    volume: preset.volume,
    pitch: preset.pitch,
  }) as Record<string, unknown>
  const res = await fetch(`${base}/api/v1/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...resolved, text, voice: fallbackVoice, sessionId }),
    signal: AbortSignal.timeout(TTS_DEFAULTS.ttsRequestTimeoutMs),
  })
  if (!res.ok) throw new Error(`TTS ${res.status}: ${await res.text()}`)
  if (!res.body) throw new Error('TTS response has no body')
  return { contentType: res.headers.get('content-type') ?? 'audio/mpeg', body: res.body }
}

/** Walk a JSON template and replace `:name` placeholders with values
 *  from `vars`. Whole-string placeholders (the value IS the
 *  placeholder, e.g. `text: ":text"`) keep the original type — a
 *  number stays a number so `JSON.stringify` encodes the right
 *  literal. Substring placeholders inside a longer string fall back
 *  to `String(value)` / `JSON.stringify(value)`. Unknown
 *  placeholders are left intact so misconfigurations surface
 *  visibly. */
export function substitute(template: unknown, vars: Record<string, unknown>): unknown {
  if (typeof template === 'string') {
    const whole = template.match(/^:(\w+)$/)
    if (whole) {
      const v = vars[whole[1]]
      return v === undefined ? template : v
    }
    return template.replace(/:(\w+)/g, (_, name: string) => {
      if (!(name in vars)) return `:${name}`
      const v = vars[name]
      if (typeof v === 'number' || typeof v === 'boolean') return JSON.stringify(v)
      return String(v)
    })
  }
  if (Array.isArray(template)) return template.map(v => substitute(v, vars))
  if (template && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(template)) out[k] = substitute(v, vars)
    return out
  }
  return template
}

/** Drain a TTS stream into a single ArrayBuffer. Used by the current
 *  decoder (Web Audio `decodeAudioData` requires a complete encoded
 *  buffer for MP3); a future incremental decoder can read from
 *  `TTSStream.body` directly and skip this helper. */
export async function readTTSStream(s: TTSStream): Promise<ArrayBuffer> {
  const reader = s.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    parts.push(value)
    total += value.byteLength
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out.buffer
}

/** One wired-up TTS engine — a model row on a provider, plus the provider's
 *  base URL for the editor. */
export interface TtsEngine {
  id: string
  displayName: string
  providerId: string
  modelId: string
  url?: string
}

/** The engine registry the TTS panel lists, with `defaults.tts.primary`. */
export async function ttsEngines(): Promise<{
  active: string
  engines: TtsEngine[]
  providers: { id: string; baseUrl: string }[]
}> {
  const r = await restGet<{ active: string; engines: TtsEngine[]; providers: { id: string; baseUrl: string }[] }>(
    '/api/v1/tts/engines',
  )
  return r ?? { active: '', engines: [], providers: [] }
}

export function createTtsEngine(body: {
  providerId: string
  modelId: string
  displayName: string
  url: string
  setActive?: boolean
}) {
  return restWrite<{ ok: boolean; engineId: string; active: string; engines: TtsEngine[] } | { error: string }>(
    'POST',
    '/api/v1/tts/engines',
    body,
  )
}

export function updateTtsEngine(
  providerId: string,
  modelId: string,
  body: { displayName: string; url?: string; setActive?: boolean },
) {
  return restWrite<{ ok: true; engine: TtsEngine; engines: TtsEngine[]; active: string } | { error: string }>(
    'PUT',
    `/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`,
    body,
  )
}

export function deleteTtsEngine(providerId: string, modelId: string) {
  return restWrite<{ ok: true; active: string; engines: TtsEngine[] }>(
    'DELETE',
    `/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`,
  )
}
