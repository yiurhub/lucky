/** The sherpa-onnx model catalog — the offline models the default STT plugin
 *  downloads and recognizes with. Each spec lists the raw files sherpa-onnx
 *  consumes; no archive extraction is involved. */

/** One file of a multi-file offline model. */
export interface STTModelFile {
  name: string
  url: string
  /** Fallback progress estimate when the download omits Content-Length. */
  sizeBytes: number
}

/** An offline STT model spec. `kind` picks the recognizer: `'whisper'` =
 *  OfflineRecognizer (multilingual batch, decodes once on stop); `'streaming'` =
 *  OnlineRecognizer (live partials while speaking, zh+en bilingual). Files
 *  download into `~/.lucky/voice-models/<id>/` and are reused thereafter. */
export interface STTModelSpec {
  id: string
  /** Short variant tag shown next to the display label (e.g. "tiny"). */
  label: string
  /** Human-facing model name (e.g. "Whisper 多语种"). */
  displayLabel: string
  kind: 'whisper' | 'streaming'
  /** Whisper language hint ('' = auto-detect). Whisper-only. */
  language?: string
  files: STTModelFile[]
}

function whisperSpec(size: string, encBytes: number, decBytes: number): STTModelSpec {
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

function streamingSpec(): STTModelSpec {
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

/** Mirror host tried when a direct huggingface.co fetch fails. `LUCKY_HF_MIRROR`
 *  overrides (set to a host, or empty to disable the fallback). */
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

export const STT_MODELS: STTModelSpec[] = [
  streamingSpec(),
  whisperSpec('tiny', 40_000_000, 40_000_000),
  whisperSpec('base', 70_000_000, 70_000_000),
  whisperSpec('small', 240_000_000, 240_000_000),
]

export const STT_MODEL_DEFAULT_ID = STT_MODELS[0].id

/** Resolve a model id back to its spec, falling back to the default model so
 *  a stale id in an old config never crashes the download path. */
export function resolveSTTModel(id?: string): STTModelSpec {
  if (id) {
    const hit = STT_MODELS.find(m => m.id === id)
    if (hit) return hit
  }
  return STT_MODELS[0]
}
