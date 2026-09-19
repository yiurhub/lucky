import { errorMessage } from '@lucky/util-core/errors.js'
// Speech-to-text via sherpa-onnx. Node-only — must live in the Electron MAIN
// process. The renderer captures the mic, downsamples to 16 kHz mono Int16 in
// an AudioWorklet, and streams PCM buffers here over IPC.
//
// Two recognizer kinds, both offline (model files cached under
// `~/.lucky/voice-models/<id>/`, downloaded on first use):
//   - streaming (default): OnlineRecognizer + a Zipformer zh+en transducer.
//     Decodes incrementally as PCM arrives, so `feedVoice` emits live partial
//     transcripts ({isFinal:false}) — recognized text fills the input box as
//     the user speaks. `stopVoice` flushes the final transcript.
//   - whisper: OfflineRecognizer + Whisper multilingual. Batch — PCM is
//     accumulated for the whole dictation and decoded once on stop, emitting
//     a single final transcript. No live partials, but one model covers 90+
//     languages.
//
// Download progress + engine state are pushed to the sender as `voice:status`
// so the renderer can surface a toast.

import { createWriteStream, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import https from 'node:https'
import type { WebContents } from 'electron'
import type { OnlineStream } from 'sherpa-onnx-node'
import {
  VOICE_MODELS,
  VOICE_MODEL_DEFAULT_ID,
  resolveVoiceModel,
  HF_MIRROR_HOST,
  hfMirrorUrl,
} from '@lucky/contracts/app-config.js'

const MODELS_DIR = join(homedir(), '.lucky', 'voice-models')
const SAMPLE_RATE = 16_000
/** Mirror host tried when a direct huggingface.co fetch fails. `LUCKY_HF_MIRROR`
 *  overrides (set to a host, or empty to disable the fallback). */
const MIRROR_HOST = (process.env.LUCKY_HF_MIRROR ?? HF_MIRROR_HOST).trim()

type StatusPhase = 'downloading' | 'paused' | 'loading' | 'ready' | 'error'

/** sherpa-onnx loads a platform native lib (koffi-style prebuilt .node).
 *  win32/linux x64 have published binaries; anything else → feature
 *  unavailable, the renderer gates on this before start. */
export function supported(): boolean {
  const p = process.platform
  const a = process.arch
  return (p === 'win32' || p === 'linux') && a === 'x64'
}

// sherpa-onnx-node is ESM-imported lazily (its module eval loads the native
// addon, which would crash main startup on an unsupported platform) and only
// after the supported() gate. It ships no .d.ts, so the recognizer/stream
// are typed loosely here.
/** The addon's surface, from the ambient declaration in `sherpa-onnx-node.d.ts`. */
type Sherpa = typeof import('sherpa-onnx-node')
/** A loaded recognizer instance — the streaming one or the batch one. */
type Recognizer = InstanceType<Sherpa['OnlineRecognizer']> | InstanceType<Sherpa['OfflineRecognizer']>
/** A recognizer together with the session kind it serves. The two are decided
 *  in one place, so returning them together is what lets `Session` narrow. */
type LoadedRecognizer =
  | { kind: 'streaming'; recognizer: InstanceType<Sherpa['OnlineRecognizer']> }
  | { kind: 'whisper'; recognizer: InstanceType<Sherpa['OfflineRecognizer']> }
/** The package is CommonJS: a dynamic import yields the named exports, or one
 *  `default` holding them, depending on how the loader interops it. */
type RecognizerModule = Sherpa & { default?: Sherpa }
let libPromise: Promise<Sherpa> | null = null
function loadLib(): Promise<Sherpa> {
  if (!libPromise) {
    libPromise = import('sherpa-onnx-node').then((mod: RecognizerModule) =>
      mod.OfflineRecognizer ? mod : (mod.default ?? mod),
    )
  }
  return libPromise
}

interface SessionBase {
  sender: WebContents
  /** Whisper: accumulated PCM for batch decode on stop. Streaming: unused. */
  chunks: Float32Array[]
}

/** One dictation in progress. The kind selects the recognizer, so the
 *  streaming-only decoders narrow on it instead of re-checking every field. */
type Session =
  | SessionBase & {
    kind: 'streaming'
    recognizer: InstanceType<Sherpa['OnlineRecognizer']>
    /** The live stream fed by every `feedVoice`. */
    stream: OnlineStream
    /** Text committed at past utterance endpoints. */
    committedText: string
    /** Throttle — last emit time (ms) and last emitted text. */
    lastEmitMs: number
    lastText: string
  }
  | SessionBase & {
    kind: 'whisper'
    recognizer: InstanceType<Sherpa['OfflineRecognizer']>
  }

let session: Session | null = null
// Bumped on every start/stop so an in-flight (mid-download) start can tell it
// was superseded and bail before arming a recognizer the user already stopped.
let startSeq = 0

// One OfflineRecognizer per model id, kept alive for reuse across dictations
// (model load is the expensive step; stream creation is cheap).
const recognizerCache = new Map<string, LoadedRecognizer>()

function emitStatus(
  sender: WebContents,
  phase: StatusPhase,
  extra?: { progress?: number; message?: string; modelId?: string },
): void {
  try {
    sender.send('voice:status', { phase, ...extra })
  } catch {
    /* sender destroyed */
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p)
    return st.isFile()
  } catch {
    return false
  }
}

/** Turn a raw download error into a user-facing Chinese message. Network-class
 *  failures (hosts block, DNS, timeout, reset) get actionable guidance — these
 *  are by far the most common cause; everything else passes through verbatim. */
function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? errorMessage(e) : String(e)
  if (/(ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)/i.test(msg)) {
    return '模型下载失败：无法连接 huggingface.co，镜像亦不可达。请检查 hosts/网络/代理，或设置 LUCKY_HF_MIRROR 环境变量指定可用镜像。'
  }
  return msg
}

/** Return every configured model with its downloaded state. Read-only; cheap;
 *  safe to call from the settings panel on every focus. */
export async function listVoiceModels(): Promise<
  { id: string; label: string; displayLabel: string; sizeBytes: number; downloaded: boolean }[]
> {
  return Promise.all(
    VOICE_MODELS.map(async (spec) => {
      const dir = join(MODELS_DIR, spec.id)
      const have = await Promise.all(spec.files.map(f => fileExists(join(dir, f.name))))
      return {
        id: spec.id,
        label: spec.label,
        displayLabel: spec.displayLabel,
        sizeBytes: spec.files.reduce((a, f) => a + f.sizeBytes, 0),
        downloaded: have.every(Boolean),
      }
    }),
  )
}

/** Pre-download a model's files without arming a recognizer. No-op if every
 *  file is already on disk. Progress streams to `sender` as `voice:status` so
 *  the settings UI can show a bar. On pause, `ensureModel` returns a `.part`
 *  path and `voice:download-done` is NOT emitted — the renderer relies on the
 *  'paused' status event to show the resume controls. */
export async function downloadVoiceModel(sender: WebContents, modelId: string): Promise<void> {
  if (!supported()) throw new Error('当前系统不支持离线语音识别（需 Windows x64 / Linux x64）')
  let result: string
  try {
    result = await ensureModel(modelId, sender)
  } catch (e) {
    // Re-throw a friendly message so the IPC rejection the renderer awaits
    // carries something actionable. No `voice:status` error here — that
    // channel is owned by the dictation flow (app.tsx); the settings panel
    // surfaces this via the rejected promise instead, avoiding a double toast.
    throw new Error(friendlyError(e), { cause: e })
  }
  // On pause, ensureModel returns a .part path. The renderer's download-done
  // handler would wipe the paused state — don't fire it.
  if (!result.endsWith('.part')) {
    try {
      sender.send('voice:download-done', { modelId })
    } catch {
      /* sender gone */
    }
  }
}

/** Delete a downloaded model directory. Used by the settings panel's "释放空
 *  间" affordance. The in-memory recognizer cache is invalidated so the next
 *  dictation re-loads from disk. */
export async function removeVoiceModel(modelId: string): Promise<void> {
  const spec = resolveVoiceModel(modelId)
  await fs.rm(join(MODELS_DIR, spec.id), { recursive: true, force: true })
  recognizerCache.delete(spec.id)
}

// Per-model download state. A user-initiated pause flips `paused=true`; the
// active download loop observes this between chunk writes and stops fetching.
// A subsequent resume re-enters `ensureModel` which sees the on-disk `.part`
// and continues from its byte offset via HTTP Range.
const downloadState = new Map<string, { paused: boolean; cancelled: boolean }>()
// Track the active ensureModel promise per model id so cancelVoiceDownload can
// await it — the file handle is only released after ws.close() resolves.
const downloadDone = new Map<string, Promise<void>>()

export function pauseVoiceDownload(modelId: string): boolean {
  const s = downloadState.get(modelId)
  if (!s) return false
  s.paused = true
  return true
}
export function resumeVoiceDownload(modelId: string): boolean {
  const s = downloadState.get(modelId)
  if (!s) return false
  s.paused = false
  return true
}
export async function cancelVoiceDownload(modelId: string): Promise<boolean> {
  const s = downloadState.get(modelId)
  if (!s) return false
  s.cancelled = true
  s.paused = false
  const done = downloadDone.get(modelId)
  if (done) await done.catch(() => {})
  return true
}

/** Download every file of a model into `~/.lucky/voice-models/<id>/`. Files
 *  are fetched one at a time with HTTP Range resume; progress is reported as
 *  a cumulative fraction across the whole model so the UI bar tracks the
 *  total, not per-file. No extraction — sherpa-onnx consumes the raw files.
 *
 *  Returns the model directory on success, or a `.part` path when paused
 *  mid-batch (so the caller can distinguish "done" from "paused"). */
async function ensureModel(modelId: string, sender: WebContents): Promise<string> {
  const spec = resolveVoiceModel(modelId)
  const dir = join(MODELS_DIR, spec.id)
  // Fast path: every file already on disk.
  const present = await Promise.all(spec.files.map(f => fileExists(join(dir, f.name))))
  if (present.every(Boolean)) {
    // Clean any stale .part left by an interrupted run.
    for (const f of spec.files) await fs.rm(join(dir, `${f.name}.part`), { force: true }).catch(() => {})
    return dir
  }

  await fs.mkdir(dir, { recursive: true })
  const state = { paused: false, cancelled: false }
  downloadState.set(modelId, state)

  let resolveDone!: () => void
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  downloadDone.set(modelId, donePromise)

  try {
    const totalBytes = spec.files.reduce((a, f) => a + f.sizeBytes, 0)
    let doneBytes = 0
    for (const f of spec.files) {
      const dest = join(dir, f.name)
      if (await fileExists(dest)) {
        doneBytes += f.sizeBytes
        continue
      }
      const part = join(dir, `${f.name}.part`)
      const onProgress = (p: number): void => {
        const overall = totalBytes > 0 ? (doneBytes + p * f.sizeBytes) / totalBytes : 0
        emitStatus(sender, 'downloading', { progress: overall, modelId })
      }
      // Prime the bar at the current cumulative fraction so it paints
      // instantly, before the first chunk arrives.
      onProgress(0)
      try {
        await download(f.url, part, f.sizeBytes, state, onProgress)
      } catch (e) {
        // huggingface.co is frequently blocked (hosts) or slow in CN; retry
        // the file once via the configured mirror before giving up. Same .part
        // → Range resume is valid (identical content). Never retry a cancel.
        if (state.cancelled || !MIRROR_HOST) throw e
        await download(hfMirrorUrl(f.url, MIRROR_HOST), part, f.sizeBytes, state, onProgress)
      }
      if (state.cancelled) {
        await fs.rm(part, { force: true }).catch(() => {})
        throw new Error('已取消')
      }
      if (state.paused) {
        // Keep downloadState so pause/resume can still find it; it's replaced
        // on the next resume→ensureModel. Leave the .part for Range resume.
        downloadDone.delete(modelId)
        resolveDone()
        emitStatus(sender, 'paused', { modelId })
        return part
      }
      await fs.rename(part, dest)
      doneBytes += f.sizeBytes
    }
    downloadState.delete(modelId)
    downloadDone.delete(modelId)
    resolveDone()
    return dir
  } catch (e) {
    downloadState.delete(modelId)
    downloadDone.delete(modelId)
    resolveDone()
    throw e
  }
}

/** Streaming download with redirect + resume + pause/cancel. Writes to `dest`
 *  (the `.part` path); caller renames to the final name once it resolves.
 *  Resume: a `.part` with N bytes already on disk carries `Range: bytes=N-`
 *  so the server picks up where we left off; progress is the cumulative
 *  fraction (already-downloaded + new). */
function download(
  url: string,
  dest: string,
  fallbackSize: number,
  state: { paused: boolean; cancelled: boolean },
  onProgress: (p: number) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const fetch = (u: string): void => {
      // Read any existing partial so we can resume via Range.
      fs.stat(dest)
        .then((st) => { get(u, st.size) })
        .catch(() => { get(u, 0) })
    }
    const get = (u: string, resumeOffsetIn: number): void => {
      let resumeOffset = resumeOffsetIn
      const headers: Record<string, string> = {}
      if (resumeOffset > 0) headers['Range'] = `bytes=${resumeOffset}-`
      const req = https.get(u, { headers }, (res) => {
        const code = res.statusCode ?? 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume()
          fetch(new URL(res.headers.location, u).toString())
          return
        }
        // 206 = partial content (resume worked); 200 = full body (server
        // ignored Range — restart from 0 in that case).
        if (code !== 200 && code !== 206) {
          res.resume()
          reject(new Error(`模型下载失败 HTTP ${code}`))
          return
        }
        if (code === 200) resumeOffset = 0
        const contentLen = Number(res.headers['content-length']) || 0
        const total = resumeOffset + contentLen || fallbackSize
        let got = resumeOffset
        let last = -1
        // Guard against double-close: pause/cancel explicitly calls
        // ws.close(); the 'finish' handler must not call it again.
        let userStopped = false
        const ws = createWriteStream(dest, { flags: code === 206 ? 'a' : 'w' })
        res.on('data', (chunk: Buffer) => {
          got += chunk.length
          const p = total > 0 ? got / total : 0
          if (p - last >= 0.02 || p >= 1) {
            last = p
            onProgress(Math.min(1, p))
          }
          if (!userStopped && (state.paused || state.cancelled)) {
            userStopped = true
            res.destroy()
            // ws.close() (not destroy) — waits for the OS to release the
            // file handle before calling back, so the next write to the same
            // path won't hit EPERM on Windows.
            ws.close(() => {
              if (state.cancelled) reject(new Error('已取消'))
              else resolve()
            })
          }
        })
        res.pipe(ws)
        ws.on('finish', () => {
          if (!userStopped) {
            ws.close((err) => {
              if (err) reject(err)
              else resolve()
            })
          }
        })
        ws.on('error', (err) => {
          if (!userStopped) reject(err)
        })
      })
      req.on('error', reject)
    }
    fetch(url)
  })
}

async function getRecognizer(modelId: string, sender: WebContents): Promise<LoadedRecognizer> {
  const cached = recognizerCache.get(modelId)
  if (cached) return cached
  emitStatus(sender, 'loading', { modelId })
  const lib = await loadLib()
  const spec = resolveVoiceModel(modelId)
  const dir = join(MODELS_DIR, spec.id)
  let loaded: LoadedRecognizer
  if (spec.kind === 'streaming') {
    // OnlineRecognizer + Zipformer transducer: incremental decode → live
    // partials. Resolve files by role so a renamed spec still loads.
    const enc = spec.files.find(f => /encoder/i.test(f.name))
    const dec = spec.files.find(f => /decoder/i.test(f.name))
    const joiner = spec.files.find(f => /joiner/i.test(f.name))
    const tok = spec.files.find(f => /token/i.test(f.name))
    if (!enc || !dec || !joiner || !tok) throw new Error('模型文件缺失：encoder/decoder/joiner/tokens')
    const OnlineRecognizer: Sherpa['OnlineRecognizer'] = lib.OnlineRecognizer
    loaded = { kind: 'streaming', recognizer: new OnlineRecognizer({
      featureConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(dir, enc.name),
          decoder: join(dir, dec.name),
          joiner: join(dir, joiner.name),
        },
        tokens: join(dir, tok.name),
        numThreads: 1,
        provider: 'cpu',
        debug: false,
      },
      enableEndpoint: true,
      rule1MinTrailingSilence: 2.4,
      rule2MinTrailingSilence: 1.2,
      rule3MinUtteranceLength: 20,
    }) }
  } else {
    // OfflineRecognizer + Whisper: batch decode on stop.
    const enc = spec.files.find(f => /encoder/i.test(f.name))
    const dec = spec.files.find(f => /decoder/i.test(f.name))
    const tok = spec.files.find(f => /token/i.test(f.name))
    if (!enc || !dec || !tok) throw new Error('模型文件缺失：encoder/decoder/tokens')
    const OfflineRecognizer: Sherpa['OfflineRecognizer'] = lib.OfflineRecognizer
    loaded = { kind: 'whisper', recognizer: new OfflineRecognizer({
      modelConfig: {
        whisper: {
          encoder: join(dir, enc.name),
          decoder: join(dir, dec.name),
          language: spec.language ?? '', // '' → auto-detect (multilingual)
          task: 'transcribe',
          tailPaddings: 1000,
        },
        tokens: join(dir, tok.name),
        numThreads: 1,
        provider: 'cpu',
        debug: false,
      },
    }) }
  }
  recognizerCache.set(modelId, loaded)
  return loaded
}

/** Begin a dictation. Resolves once the recognizer is armed; the renderer
 *  then streams PCM via `feedVoice`. A prior in-flight or active session is
 *  torn down first. Streaming models emit live partials as PCM arrives;
 *  Whisper (batch) decodes once on stop only. */
export async function startVoice(sender: WebContents, opts: { modelId?: string }): Promise<void> {
  if (!supported()) throw new Error('当前系统不支持离线语音识别（需 Windows x64 / Linux x64）')
  await stopVoice(sender) // also bumps startSeq, canceling any in-flight start
  const mySeq = ++startSeq
  const modelId = opts.modelId || VOICE_MODEL_DEFAULT_ID

  // Eagerly announce "listening" so the renderer's input box can lock the
  // textarea + paint the halo the instant the hotkey fires — BEFORE the
  // (possibly long) model download/load completes. Every exit path below
  // emits voice:listening=false to keep the UI honest.
  try {
    sender.send('voice:listening', true)
  } catch {
    /* sender gone */
  }

  try {
    await ensureModel(modelId, sender)
    if (mySeq !== startSeq) {
      try {
        sender.send('voice:listening', false)
      } catch {}
      return
    }
    const loaded = await getRecognizer(modelId, sender)
    if (mySeq !== startSeq) {
      try {
        sender.send('voice:listening', false)
      } catch {}
      return
    }

    if (loaded.kind === 'streaming') {
      session = {
        sender,
        ...loaded,
        chunks: [],
        stream: loaded.recognizer.createStream(),
        committedText: '',
        lastEmitMs: 0,
        lastText: '',
      }
    } else {
      session = { sender, ...loaded, chunks: [] }
    }
    emitStatus(sender, 'ready', { modelId })
  } catch (e) {
    try {
      sender.send('voice:listening', false)
    } catch {}
    const msg = e instanceof Error ? errorMessage(e) : String(e)
    emitStatus(sender, 'error', { message: msg })
    throw e
  }
}

/** Feed one 16 kHz mono 16-bit PCM buffer, converted to Float32 [-1,1] (the
 *  format sherpa-onnx expects). For a streaming model the chunk is decoded
 *  right away and any new partial text is emitted ({isFinal:false}); for
 *  Whisper the chunk is just accumulated — the whole dictation decodes on
 *  stop. Fire-and-forget IPC, so partial emits are throttled to ≥100 ms. */
export async function feedVoice(_sender: WebContents, buf: Buffer): Promise<void> {
  const s = session
  if (!s) return
  const i16 = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1)
  const f32 = new Float32Array(i16.length)
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768
  if (s.kind === 'streaming') decodeStreaming(s, f32)
  else s.chunks.push(f32)
}

/** Incremental decode for the streaming model: feed the chunk, drain the
 *  decoder, emit the accumulated (committed + live partial) text when it
 *  changes (throttled), and commit + reset at an utterance endpoint. */
function decodeStreaming(s: Extract<Session, { kind: 'streaming' }>, samples: Float32Array): void {
  const { stream } = s
  stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
  while (s.recognizer.isReady(stream)) s.recognizer.decode(stream)
  const partial = (s.recognizer.getResult(stream) as { text?: string } | undefined)?.text ?? ''
  const full = (s.committedText ?? '') + partial
  const now = Date.now()
  if (full && full !== s.lastText && now - (s.lastEmitMs ?? 0) >= 100) {
    s.lastText = full
    s.lastEmitMs = now
    try {
      s.sender.send('voice:transcript', { text: full, isFinal: false })
    } catch {
      /* sender gone */
    }
  }
  if (s.recognizer.isEndpoint(stream)) {
    // Boundary reached: fold the partial into the committed text and reset
    // the decoder so the next segment transcribes fresh.
    s.committedText = (s.committedText ?? '') + partial
    s.recognizer.reset(stream)
    s.lastText = s.committedText // sync so next chunk doesn't re-emit stale
  }
}

/** End the dictation and emit the final transcript ({text, isFinal:true}),
 *  then drop the session. Safe to call when no session is active. Streaming:
 *  signal end-of-input, drain the decoder, and ship committed + trailing
 *  partial. Whisper: concatenate the accumulated PCM and decode once. */
export async function stopVoice(sender: WebContents): Promise<void> {
  startSeq++ // cancel any in-flight start still awaiting model load
  const s = session
  session = null
  if (!s) return
  try {
    sender.send('voice:listening', false)
  } catch {
    /* sender gone */
  }
  try {
    if (s.kind === 'streaming') {
      s.stream.inputFinished()
      while (s.recognizer.isReady(s.stream)) s.recognizer.decode(s.stream)
      const partial = (s.recognizer.getResult(s.stream) as { text?: string } | undefined)?.text ?? ''
      const text = ((s.committedText ?? '') + partial).trim()
      if (text) s.sender.send('voice:transcript', { text, isFinal: true })
      return
    }
    const total = s.chunks.reduce((a, c) => a + c.length, 0)
    if (total === 0) return
    const samples = new Float32Array(total)
    let off = 0
    for (const c of s.chunks) {
      samples.set(c, off)
      off += c.length
    }
    const stream = s.recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
    s.recognizer.decode(stream)
    const result = s.recognizer.getResult(stream) as { text?: string } | undefined
    const text = (result?.text ?? '').trim()
    if (text) s.sender.send('voice:transcript', { text, isFinal: true })
  } catch {
    /* decode error — drop, no transcript */
  }
}
