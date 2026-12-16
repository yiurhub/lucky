// Shared config used by both main process and renderer.
// Keep this file tiny — values that need to be in sync between the two processes.

/** Window geometry limits applied by main when resizing. */
export const WINDOW_LIMITS = {
  minW: 200,
  minH: 240,
  /** Pet never covers more than this fraction of the work area. */
  maxRatio: 0.7,
  /** Default offset from screen edges when placing the window. */
  edgeOffset: 20,
} as const

/** Default window size when launching. */
export const WINDOW_DEFAULTS = {
  defaultWidth: 280,
  defaultHeight: 360,
} as const

/** The port the web application is served on, beside the backend's own. The web
 *  head binds it too, so the document and `/api` share an origin there.
 *
 *  Read from the environment so the BUILD and the SERVER agree: apps/web's vite
 *  config pins its dev server to this value, and the backend binds it — two
 *  readers of one number, which must move together. `LUCKY_WEB_PORT` moves both;
 *  the default is the address the desktop has always used.
 *
 *  (The API's own port is the separate `config.api.port` — this is the
 *  document's, and it is deliberately not read from config.json: vite needs it
 *  at build time, when no config file is in play.) */
export const WEB_PORT = Number(process.env.LUCKY_WEB_PORT) || 5173

/** Filename pattern for the preload entry point. */
export const PRELOAD_GLOB = 'index.*'

/** Filename patterns we treat as Live2D model descriptors. */
export const MODEL_GLOBS: readonly string[] = ['*.model3.json']

/** Subdirectories we never recurse into when scanning for models. */
export const MODEL_SKIP_DIRS: readonly string[] = ['node_modules']

/** TTS defaults. Single source of truth — main's Zod schema and the
 *  renderer's initial chat state both read from this object. Field
 *  names match the `Settings` type so the same shape flows through
 *  IPC, the chat store, and persisted config. Which voice the pet
 *  speaks with is not here: the backend resolves it from the persona
 *  card and the engine's own row. */
export const TTS_DEFAULTS = {
  ttsEnabled: true,
  autoPlayTTS: true,
  /** Shortest sentence (characters) the queue speaks on its own: a
   *  boundary below it keeps accumulating, so an opener like "嗯。"
   *  rides with the next sentence instead of becoming its own
   *  synthesis request. Hermes' `tts.streaming.min_len` default is 20 for
   *  English; hermes' own note is that a CJK opener of 5-7 characters is a
   *  whole clause, so a Chinese-first product speaks from 6 and a user who
   *  wants coarser chunks raises it. */
  ttsMinSegmentChars: 6,
  voiceVolume: 0.8,
  voiceSpeed: 1.0,
  /** Per-segment synthesis fetch/stall timeout (ms). Covers the wait for
   *  response headers (cloud synthesis starts after generating a segment) and
   *  each body read; past it the segment fails instead of wedging the queue. */
  ttsRequestTimeoutMs: 30_000,
} as const

/** Voice input (offline STT in the Electron main process) defaults.
 *  Single source of truth — main's Zod schema and the renderer both read
 *  this. The hotkey may be a single key ("t") or a modifier combo
 *  ("ctrl+shift+v", "meta+k"). In the desktop shell a modifier combo is
 *  registered OS-wide (toggle start/stop via Electron's globalShortcut);
 *  a bare key stays window-local push-to-talk, where the renderer matches
 *  every modifier strictly (extra modifiers on the event disqualify it) so
 *  the same key bound with and without a modifier never collide. `autoSend`
 *  fires the recognized text straight through the chat pipeline when
 *  recognition ends; turn it off to leave the dictated text in the input
 *  box for editing before sending.
 *
 *  `modelId` selects the offline model — defaults to the streaming
 *  Zipformer (zh+en) for live recognition; switch to a Whisper model in
 *  settings for other languages (batch, decode-on-stop). */
export const VOICE_INPUT_DEFAULTS = {
  enabled: true,
  modelId: 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
  hotkey: 't',
  autoSend: true,
} as const

/** One file of a multi-file offline model (sherpa-onnx ships the encoder,
 *  decoder and tokens as separate files, not a single archive). */
export interface VoiceModelFile {
  name: string
  url: string
  /** Fallback progress estimate when the download omits Content-Length. */
  sizeBytes: number
}

/** An offline STT model spec. `kind` picks the recognizer: 'whisper' =
 *  OfflineRecognizer (multilingual batch — decodes once on stop, no live
 *  partials); 'streaming' = OnlineRecognizer (live partials as you speak,
 *  zh+en bilingual). Files download into `~/.lucky/voice-models/<id>/` and
 *  are reused thereafter. */
export interface VoiceModelSpec {
  id: string
  /** Short variant tag shown next to the display label (e.g. "tiny"). */
  label: string
  /** Human-facing model name (e.g. "Whisper 多语种"). */
  displayLabel: string
  kind: 'whisper' | 'streaming'
  /** Whisper language hint ('' = auto-detect). Whisper-only — streaming
   *  models are fixed-language (zh+en), so this is optional. */
  language?: string
  files: VoiceModelFile[]
}

/** Whisper multilingual models by size — all cover Chinese, English and 90+
 *  other languages (auto-detect); bigger = more accurate but a larger
 *  download. int8 quantization keeps each ONNX file in the tens-to-hundreds
 *  of MB. Batch (decode-on-stop) — use the streaming model for live text. */
function whisperSpec(size: string, encBytes: number, decBytes: number): VoiceModelSpec {
  const repo = `sherpa-onnx-whisper-${size}`
  const base = `https://huggingface.co/csukuangfj/${repo}/resolve/main`
  return {
    id: repo,
    label: size,
    displayLabel: 'Whisper 多语种',
    kind: 'whisper',
    language: '',
    files: [
      { name: `${size}-encoder.int8.onnx`, url: `${base}/${size}-encoder.int8.onnx`, sizeBytes: encBytes },
      { name: `${size}-decoder.int8.onnx`, url: `${base}/${size}-decoder.int8.onnx`, sizeBytes: decBytes },
      { name: `${size}-tokens.txt`, url: `${base}/${size}-tokens.txt`, sizeBytes: 500_000 },
    ],
  }
}

/** The streaming (OnlineRecognizer) model — a Zipformer transducer trained on
 *  Chinese + English. Unlike Whisper it decodes incrementally, so the
 *  dictation can emit live partial transcripts as the user speaks. Four files
 *  (encoder/decoder/joiner transducer + tokens); ~200 MB int8. Listed first
 *  so it is the default — Whisper models follow for multilingual / batch use. */
function streamingSpec(): VoiceModelSpec {
  const repo = 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20'
  const base = `https://huggingface.co/csukuangfj/${repo}/resolve/main`
  const enc = 'encoder-epoch-99-avg-1.int8.onnx'
  const dec = 'decoder-epoch-99-avg-1.int8.onnx'
  const joiner = 'joiner-epoch-99-avg-1.int8.onnx'
  return {
    id: repo,
    label: '中英',
    displayLabel: 'Zipformer 流式',
    kind: 'streaming',
    files: [
      { name: enc, url: `${base}/${enc}`, sizeBytes: 182_000_000 },
      { name: dec, url: `${base}/${dec}`, sizeBytes: 13_000_000 },
      { name: joiner, url: `${base}/${joiner}`, sizeBytes: 3_200_000 },
      { name: 'tokens.txt', url: `${base}/tokens.txt`, sizeBytes: 60_000 },
    ],
  }
}
/** Mirror host used when a direct huggingface.co fetch fails (blocked by
 *  hosts/firewall, or slow). hf-mirror.com is the community HF mirror —
 *  same URL paths, so only the host swaps. Overridable via the
 *  `LUCKY_HF_MIRROR` env var in the main process; an empty value disables
 *  the mirror fallback (direct HF only). */
export const HF_MIRROR_HOST = 'hf-mirror.com'

/** Replace the host of a huggingface.co URL with a mirror host, leaving the
 *  path untouched. Non-HF URLs are returned unchanged. */
export function hfMirrorUrl(url: string, host = HF_MIRROR_HOST): string {
  if (!host) return url
  try {
    const u = new URL(url)
    if (u.hostname === 'huggingface.co' || u.hostname === 'www.huggingface.co') u.host = host
    return u.toString()
  } catch {
    return url
  }
}

export const VOICE_MODELS: VoiceModelSpec[] = [
  streamingSpec(),
  whisperSpec('tiny', 40_000_000, 40_000_000),
  whisperSpec('base', 70_000_000, 70_000_000),
  whisperSpec('small', 240_000_000, 240_000_000),
]

export const VOICE_MODEL_DEFAULT_ID = VOICE_MODELS[0].id

/** Resolve a model id back to its spec. Falls back to the default model so
 *  a stale id in an old config never crashes the download path. */
export function resolveVoiceModel(id?: string): VoiceModelSpec {
  if (id) {
    const hit = VOICE_MODELS.find(m => m.id === id)
    if (hit) return hit
  }
  return VOICE_MODELS[0]
}

/** Idle timeout (ms) for the chat input box — the input auto-closes
 *  after this many ms of no keystrokes. Renderer resets on every
 *  keydown while the input is open. */
export const CHAT_INPUT_DEFAULTS = {
  idleMs: 60_000,
} as const
