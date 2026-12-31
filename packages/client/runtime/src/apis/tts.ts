import { TTS_DEFAULTS } from '@lucky/contracts/app-config.js'
import { invoke, invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { windowSessionId } from '@lucky/client-runtime/apis/base.js'

export interface TTSStream {
  /** MIME from the response (audio/mpeg for the default provider). */
  contentType: string
  /** Set when the engine answered with raw PCM (`audio/pcm; rate=24000;
   *  channels=1`): the body is interleaved s16le at this rate and channel
   *  count, playable as it arrives. Absent for every encoded format, which
   *  keeps the whole-buffer decode path. */
  pcm?: { rate: number; channels: number }
  /** Synthesized audio bytes as a ReadableStream — consumers that need a
   *  single buffer (Web Audio's decodeAudioData) read until it closes. */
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

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error('TTS aborted')
  error.name = 'AbortError'
  return error
}

/** Settle `promise` early when `signal` aborts; the losing promise keeps a
 *  rejection handler so an aborted call leaves nothing unhandled. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined)
    return Promise.reject(abortError(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(abortError(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

function decodeBase64(base64: string): Uint8Array {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** Synthesize the text and expose the audio as a single-chunk ReadableStream.
 *  The window's own session rides along, so the backend speaks through the
 *  engine and voice that character sounds with, the same resolution the
 *  gateway's voice replies get. */
export async function tts(text: string, opts: TtsOptions, signal?: AbortSignal): Promise<TTSStream> {
  const sessionId = await windowSessionId()
  const deadline = AbortSignal.timeout(TTS_DEFAULTS.ttsRequestTimeoutMs)
  const bound = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
  if (bound.aborted) throw abortError(bound)
  const result = await untilAborted(
    invoke<{ base64: string; contentType: string }>('tts.synthesize', { text, sessionId, ...opts }),
    bound,
  )
  const bytes = decodeBase64(result.base64)
  const contentType = result.contentType || 'audio/mpeg'
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.length > 0) controller.enqueue(bytes)
      controller.close()
    },
  })
  return { contentType, pcm: pcmParams(contentType), body }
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
  const r = await invokeOrNull<EnginesInfo>('tts.listEngines')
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
  return invokeEnvelope<
    { ok: boolean; engineId: string; active: string; engines: TtsEngine[] } | { error: string }
  >('tts.createEngine', { ...body })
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
  return invokeEnvelope<
    { ok: true; engine: TtsEngine; engines: TtsEngine[]; active: string } | { error: string }
  >('tts.updateEngine', { providerId, modelId, ...body })
}

export function deleteTtsEngine(providerId: string, modelId: string) {
  return invokeEnvelope<{ ok: true; active: string; engines: TtsEngine[] }>(
    'tts.deleteEngine',
    { providerId, modelId },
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
 *  drives the console's download state. */
export interface TtsDecoders {
  selected: 'wasm' | 'ffmpeg'
  installing: boolean
  decoders: TtsDecoder[]
}

/** The decoder registry the panel renders. */
export async function ttsDecoders(): Promise<TtsDecoders | null> {
  return invokeOrNull<TtsDecoders>('tts.getDecoders')
}

/** Choose the decoder. The route refuses one that is not available (an
 *  uninstalled ffmpeg), which is why the panel blocks that pick first. */
export function setTtsDecoder(selected: 'wasm' | 'ffmpeg') {
  return invokeEnvelope<{ ok: true }>('tts.setDecoder', { selected })
}

/** Start the ffmpeg download; the backend announces its settle on the event
 *  socket (`tts.decoders-changed`). `{ started: true }` when the download
 *  began, `{ ok: true }` when it was already installed. */
export function installFfmpeg() {
  return invokeEnvelope<{ started?: boolean; ok?: boolean }>('tts.installFfmpeg')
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
  const r = await invokeOrNull<{ voices: TtsVoices }>('tts.listVoices')
  return r?.voices ?? {}
}

export function addTtsVoice(providerId: string, voice: TtsVoice) {
  return invokeEnvelope<{ ok: true; providerId: string; voices: TtsVoice[] }>('tts.addVoice', {
    providerId,
    id: voice.id,
    name: voice.name,
    ...(voice.description ? { description: voice.description } : {}),
  })
}

export function updateTtsVoice(providerId: string, voiceId: string, voice: { name?: string; description?: string }) {
  return invokeEnvelope<{ ok: true; providerId: string; voices: TtsVoice[] }>('tts.updateVoice', {
    providerId,
    voiceId,
    ...voice,
  })
}

export function deleteTtsVoice(providerId: string, voiceId: string) {
  return invokeEnvelope<{ ok: true; providerId: string; voices: TtsVoice[] }>('tts.deleteVoice', {
    providerId,
    voiceId,
  })
}
