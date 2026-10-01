import { TTS_DEFAULTS } from '@lucky/contracts/app-config.js'
import { getApiBaseUrl, windowSessionId } from './base'
import { restGet, restWrite } from './rest'

export interface TTSStream {
  /** MIME from the response (audio/mpeg for the default provider). */
  contentType: string
  /** Set when the engine answered with raw PCM (`audio/pcm; rate=24000;
   *  channels=1`): the body is interleaved s16le at this rate and channel
   *  count, playable as it arrives. Absent for every encoded format, which
   *  keeps the whole-buffer decode path. */
  pcm?: { rate: number; channels: number }
  /** Encoded audio chunks as the backend ships them — the body is a
   *  chunked ReadableStream so the first bytes land before synthesis
   *  finishes. Consumers that can decode incrementally can wire
   *  straight to this; consumers that need a single buffer (Web Audio's
   *  decodeAudioData) read until the stream closes. */
  body: ReadableStream<Uint8Array>
}

/** The PCM parameters a response's Content-Type declares, when it declares PCM
 *  at all. Absent rate → undefined: without it the stream cannot be played
 *  (hermes reads the same two parameters off the response headers,
 *  `_sample_rate_from_headers` in tts_streaming.py). */
function pcmParams(contentType: string): { rate: number; channels: number } | undefined {
  if (!/^audio\/pcm\b/i.test(contentType)) return undefined
  const param = (name: string): number | undefined => {
    const m = new RegExp(`(?:^|[;\\s])${name}\\s*=\\s*(\\d+)`, 'i').exec(contentType)
    return m ? Number(m[1]) : undefined
  }
  const rate = param('rate')
  if (rate === undefined || rate <= 0) return undefined
  return { rate, channels: param('channels') ?? 1 }
}

/** How one segment is spoken: the knobs the window owns. The engine and the
 *  voice are the backend's to resolve — the session's persona card names them,
 *  and the engine's row and its provider's registry answer for a card that
 *  doesn't. */
export interface TtsOptions {
  volume?: number
  speed?: number
  pitch?: number
}

/** Open the TTS stream: post the text, resolve as soon as the chunked response
 *  headers are in — `TTSStream.body` is a ReadableStream the caller reads at
 *  its own pace. The window's own session rides along, so the backend speaks
 *  through the engine and voice that character sounds with, the same
 *  resolution the gateway's voice replies get. */
export async function tts(text: string, opts: TtsOptions): Promise<TTSStream> {
  const base = await getApiBaseUrl()
  const sessionId = await windowSessionId()
  // The timeout bounds the wait for the response HEADERS, not the body: the
  // body is a live stream the queue reads for the whole playback, so a signal
  // still armed after `fetch` resolves aborts a perfectly healthy download
  // mid-read (Chromium surfaces that as "BodyStreamBuffer was aborted").
  const abort = new AbortController()
  const timer = setTimeout(() => { abort.abort() }, TTS_DEFAULTS.ttsRequestTimeoutMs)
  let res: Response
  try {
    res = await fetch(`${base}/api/v1/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, sessionId, ...opts }),
      signal: abort.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw new Error(`TTS ${res.status}: ${await res.text()}`)
  if (!res.body) throw new Error('TTS response has no body')
  const contentType = res.headers.get('content-type') ?? 'audio/mpeg'
  return { contentType, pcm: pcmParams(contentType), body: guardedBody(res.body) }
}

/** A body that fails instead of hanging: a stream that delivers nothing for
 *  {@link TTS_DEFAULTS.ttsRequestTimeoutMs} is cancelled and errored. A stalled
 *  synthesis would otherwise leave `read()` pending forever, and the queue's
 *  drain loop waits on the segment that read belongs to — so one stall would
 *  keep the queue busy for good and every later reply would go unspoken, with
 *  no request, no toast and nothing in the log to say why. */
function guardedBody(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = (): void => {
    if (timer !== undefined) clearTimeout(timer)
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      clear()
      timer = setTimeout(() => {
        void reader.cancel().catch(() => undefined)
        try {
          controller.error(new Error(`TTS stream stalled (no audio for ${String(TTS_DEFAULTS.ttsRequestTimeoutMs / 1000)}s)`))
        } catch {
          /* already closed */
        }
      }, TTS_DEFAULTS.ttsRequestTimeoutMs)
      const { value, done } = await reader.read()
      if (done) {
        clear()
        try {
          controller.close()
        } catch {
          /* already closed */
        }
        return
      }
      try {
        controller.enqueue(value)
      } catch {
        /* errored by the stall guard while this read was in flight */
      }
    },
    cancel(reason) {
      clear()
      return reader.cancel(reason)
    },
  })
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
 *  base URL for the editor and the voice the engine speaks with. */
export interface TtsEngine {
  id: string
  displayName: string
  providerId: string
  modelId: string
  url?: string
  voice?: string
  /** Streaming synthesis: `"pcm"` when the provider itself answers raw PCM,
   *  `"transcode"` when the server decodes a compressed answer with ffmpeg.
   *  Absent is whole-file playback. `""` on a patch clears it. */
  stream?: 'pcm' | 'transcode' | ''
  /** Sample rate and channel count of the PCM the stream carries — 24000 and
   *  1 when the engine names neither. */
  rate?: number
  channels?: number
  /** The request body template this engine posts — `:text` / `:voice` /
   *  `:speed` / `:volume` / `:pitch` are filled in at synthesis time. */
  preset?: Record<string, unknown>
}

/** One provider the picker can register an engine on. */
export interface TtsProviderInfo {
  id: string
  baseUrl: string
}

export interface EnginesInfo {
  active: string
  engines: TtsEngine[]
  providers: TtsProviderInfo[]
}

/** The engine registry the TTS panel lists, with `defaults.tts.primary`. */
export async function ttsEngines(): Promise<EnginesInfo> {
  const r = await restGet<EnginesInfo>('/api/v1/tts/engines')
  return r ?? { active: '', engines: [], providers: [] }
}

export function createTtsEngine(body: {
  providerId: string
  modelId: string
  displayName: string
  url: string
  /** Creating a provider the store does not have yet: its address (and key /
   *  protocol, when the provider needs one). */
  baseUrl?: string
  apiKey?: string
  api?: string
  voice?: string
  stream?: 'pcm' | 'transcode'
  rate?: number
  channels?: number
  preset?: Record<string, unknown>
  setActive?: boolean
}) {
  return restWrite<
    { ok: boolean; engineId: string; active: string; engines: TtsEngine[] } | { error: string }
  >('POST', '/api/v1/tts/engines', body)
}

export function updateTtsEngine(
  providerId: string,
  modelId: string,
  body: {
    displayName: string
    url?: string
    voice?: string
    /** `""` clears streaming back to whole-file playback. */
    stream?: 'pcm' | 'transcode' | ''
    rate?: number
    channels?: number
    preset?: Record<string, unknown>
    setActive?: boolean
  },
) {
  return restWrite<
    { ok: true; engine: TtsEngine; engines: TtsEngine[]; active: string } | { error: string }
  >('PUT', `/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`, body)
}

export function deleteTtsEngine(providerId: string, modelId: string) {
  return restWrite<{ ok: true; active: string; engines: TtsEngine[] }>(
    'DELETE',
    `/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`,
  )
}

/** One decoder the backend can turn a compressed answer into PCM with: `wasm`
 *  ships in-tree, `ffmpeg` is downloaded on demand and cannot be selected
 *  before it is there. */
export interface TtsDecoder {
  id: 'wasm' | 'ffmpeg'
  available: boolean
  /** Where the decoder lives, or why it is not available. */
  detail?: string
}

/** The selected decoder, plus whether an install is in flight — `installing`
 *  is the console's poll gate. */
export interface TtsDecoders {
  selected: 'wasm' | 'ffmpeg'
  installing: boolean
  decoders: TtsDecoder[]
}

/** The decoder registry the panel renders. */
export async function ttsDecoders(): Promise<TtsDecoders | null> {
  return restGet<TtsDecoders>('/api/v1/tts/decoders')
}

/** Choose the decoder. The route refuses one that is not available (an
 *  uninstalled ffmpeg), which is why the panel blocks that pick first. */
export function setTtsDecoder(selected: 'wasm' | 'ffmpeg') {
  return restWrite<{ ok: true }>('PUT', '/api/v1/tts/decoders', { selected })
}

/** Start the ffmpeg download; the GET's `installing` flag is the progress.
 *  `{ started: true }` when the download began, `{ ok: true }` when it was
 *  already installed. */
export function installFfmpeg() {
  return restWrite<{ started?: boolean; ok?: boolean }>('POST', '/api/v1/tts/decoders/ffmpeg/install')
}

/** One voice a provider offers: its id is what the engine receives, its name
 *  is the label the picker renders, and its description is what it sounds
 *  like — the picker's secondary line. */
export interface TtsVoice {
  id: string
  name: string
  description?: string
}

/** Every provider's list, keyed by provider id — the registry the voice
 *  library renders. A provider with no voices of its own is absent. */
export type TtsVoices = Record<string, TtsVoice[]>

/** The voices each provider offers. */
export async function ttsVoices(): Promise<TtsVoices> {
  const r = await restGet<{ voices: TtsVoices }>('/api/v1/tts/voices')
  return r?.voices ?? {}
}

export function addTtsVoice(providerId: string, voice: TtsVoice) {
  return restWrite<{ ok: true; providerId: string; voices: TtsVoice[] }>(
    'POST',
    '/api/v1/tts/voices',
    {
      providerId,
      id: voice.id,
      name: voice.name,
      ...(voice.description ? { description: voice.description } : {}),
    },
  )
}

export function updateTtsVoice(providerId: string, voiceId: string, voice: { name?: string; description?: string }) {
  return restWrite<{ ok: true; providerId: string; voices: TtsVoice[] }>(
    'PUT',
    `/api/v1/tts/voices/${encodeURIComponent(providerId)}/${encodeURIComponent(voiceId)}`,
    voice,
  )
}

export function deleteTtsVoice(providerId: string, voiceId: string) {
  return restWrite<{ ok: true; providerId: string; voices: TtsVoice[] }>(
    'DELETE',
    `/api/v1/tts/voices/${encodeURIComponent(providerId)}/${encodeURIComponent(voiceId)}`,
  )
}
