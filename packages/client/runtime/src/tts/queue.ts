import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// TTS streaming queue — owns the single AudioContext playback path so
// multiple TTS requests can never overlap.
//
// One queue, one AudioContext, one AudioBufferSourceNode at a time. As
// tokens stream in, the queue slices complete sentences and plays them
// sequentially. `reset()` (called on a new user turn) stops the in-flight
// source, clears pending segments, AND bumps a generation counter so any
// in-flight `play()` that just finished loading its audio bails out
// before scheduling playback — what guarantees no overlap.
//
// AudioContext is created lazily on first use; environments without Web
// Audio (tests, headless) skip playback.

import { tts, readTTSStream } from '@lucky/client-runtime/core/api-client.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { TOAST_DURATION_ERROR_MS } from '@lucky/client-runtime/core/config.js'
import createLog from '@lucky/client-runtime/logging.js'

const log = createLog('tts')

/** Analyser FFT size for the lip-sync waveform RMS computation. 256 →
 *  128 frequency-domain bins, fine enough for a per-frame mouth value. */
const LIP_FFT_SIZE = 256
/** RMS-to-mouth gain. Waveform RMS for typical speech sits around 0.1–0.3;
 *  ×4 lifts that into the 0..1 mouth range the runtime wants. */
const LIP_GAIN = 4
/** Force-split a tail longer than this when no sentence boundary lands.
 *  Ensures a reply that never closes a sentence still plays. */
const MAX_TAIL_CHARS = 64
/** Brief settle after stop() so the audio thread silences the old
 *  source before the new turn's first segment starts (重音 fix). */
const RESET_SETTLE_MS = 50

interface Segment {
  text: string
  preset: Record<string, unknown>
}

interface LipSyncHandle {
  setMouthOpen: (v: number) => void
  onStart?: () => void
  onEnd?: () => void
}

let ctx: AudioContext | null = null
function getCtx(): AudioContext {
  if (!ctx) ctx = new AudioContext()
  return ctx
}

const cache = new Map<string, AudioBuffer>()
// LRU cap — long sessions would otherwise pin every distinct (preset, sentence)
// AudioBuffer forever; eviction kicks in once we exceed the cap and drops the
// oldest entry. Map preserves insertion order, so the first key is the oldest.
const CACHE_MAX = 200

class TTSQueue {
  private pending: Segment[] = []
  private tail = ''
  private current: AudioBufferSourceNode | null = null
  /** Bumped on every `reset()`. Each play() captures the current
   *  generation and bails out if it changed during the load — this is
   *  what makes reset() race-free against an in-flight TTS fetch. */
  private generation = 0
  /** True while a drain() loop is running. pushText/flush return early
   *  when busy and let the active loop pick up the new segments;
   *  avoids two drain loops racing on the same pending queue. */
  private draining = false
  private lip: LipSyncHandle | null = null
  /** Resolver for the in-flight playSegment's await. reset() calls this
   *  to unblock the drain loop when stopping the current source —
   *  replacing source.onended would wedge the drain loop, which is
   *  awaiting playSegment's own resolve on the same source. */
  private playResolve: (() => void) | null = null

  /** Reset for a new user turn. Stops the in-flight source, clears
   *  pending segments + tail, bumps the generation so any in-flight load
   *  aborts, and zeroes the mouth. The returned promise resolves once
   *  the old source has actually stopped — callers can `await reset()`
   *  to be sure no audio from the old turn is still in flight. Also
   *  resumes the AudioContext; Chromium/Electron suspends it on window
   *  blur or before the first user gesture, and a suspended ctx is the
   *  #1 reason `source.start()` throws and wedges the whole queue. */
  async reset(): Promise<void> {
    this.generation++
    const old = this.current
    this.current = null
    this.pending = []
    this.tail = ''
    this.lip?.setMouthOpen(0)
    try {
      await getCtx().resume()
    } catch {
      /* no user gesture yet */
    }
    if (!old) return
    try {
      old.stop()
    } catch {
      /* already stopped or never started */
    }
    // Unblock the drain loop now — without this, drain stays stuck in
    // `await playSegment` (draining stays true) and every future
    // pushText/flush early-returns. We can't replace source.onended to
    // await natural silence (that wedges playSegment's own await on the
    // same source), so we resolve playSegment directly.
    this.playResolve?.()
    this.playResolve = null
    await new Promise<void>(resolve => setTimeout(resolve, RESET_SETTLE_MS))
  }

  /** Push streamed text. The queue slices off complete sentences and
   *  enqueues them with the resolved preset. A sentence boundary is any
   *  of `。！？.!?\n`; the rest stays in the tail until the next push
   *  or `flush()`. Long tails (>= MAX_TAIL_CHARS since the last
   *  boundary) are force-split so a reply that never closes a sentence
   *  still plays. */
  pushText(chunk: string, preset: Record<string, unknown>): void {
    if (!chunk) return
    this.tail += chunk
    const segs = sliceSentences(this.tail)
    if (segs.complete.length > 0) {
      this.enqueue(segs.complete, preset)
      this.tail = segs.remainder
    }
    if (this.tail.length >= MAX_TAIL_CHARS) {
      this.enqueue([this.tail.trim()], preset)
      this.tail = ''
    }
    void this.drain()
  }

  /** Flush the tail as a final segment. Call when the AI stream ends. */
  flush(preset: Record<string, unknown>): void {
    const text = this.tail.trim()
    this.tail = ''
    if (text) this.pending.push({ text, preset })
    void this.drain()
  }

  /** Bind the lip-sync handle (mouth + idle callbacks). Pass `null` to
   *  detach (e.g. when the pet unmounts). */
  setLipSync(handle: LipSyncHandle | null): void {
    this.lip = handle
  }

  private enqueue(texts: string[], preset: Record<string, unknown>): void {
    for (const t of texts) {
      if (t.trim()) this.pending.push({ text: t.trim(), preset })
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.pending.length > 0) {
        const seg = this.pending.shift()
        if (seg === undefined) break
        const myGen = this.generation
        let buf: AudioBuffer
        try {
          buf = await this.loadSegment(seg)
        } catch (e) {
          log.warn({ err: e }, 'segment failed')
          continue
        }
        if (this.generation !== myGen) {
          this.pending = []
          this.tail = ''
          return
        }

        // playSegment failures must not leak out of drain() — if they did,
        // the `finally` below wouldn't run, `draining` would stay `true`
        // forever, and every future pushText would early-return. That's
        // the bug that makes rapid back-to-back chats go silent.
        try {
          await this.playSegment(seg, buf, myGen)
        } catch (e) {
          log.warn({ err: e }, 'playSegment failed')
        }
      }
    } finally {
      this.draining = false
    }
  }

  private async playSegment(seg: Segment, buf: AudioBuffer | null, gen: number): Promise<void> {
    if (!buf || this.generation !== gen) return
    // Best-effort resume: ctx.state can be 'suspended' before the first
    // user gesture, after the window blurs, or after a long idle. We
    // still create + start the source — source.start() on a suspended
    // ctx queues the playback and fires onended when ctx eventually
    // resumes (i.e. the next user interaction).
    const audio = getCtx()
    if (audio.state !== 'running') {
      try {
        await audio.resume()
      } catch {
        /* no user gesture yet — start() will queue */
      }
      if (this.generation !== gen) return
    }
    await new Promise<void>((resolve) => {
      const source = audio.createBufferSource()
      source.buffer = buf
      const analyser = audio.createAnalyser()
      analyser.fftSize = LIP_FFT_SIZE
      source.connect(analyser)
      analyser.connect(audio.destination)
      this.current = source
      this.lip?.onStart?.()
      const data = new Uint8Array(analyser.fftSize)
      let raf = 0
      // Per-frame waveform RMS → mouth openness (0..1).
      const loop = (): void => {
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (const v of data) {
          const x = (v - 128) / 128
          sum += x * x
        }
        const rms = Math.sqrt(sum / data.length)
        this.lip?.setMouthOpen(Math.min(1, rms * LIP_GAIN))
        raf = requestAnimationFrame(loop)
      }
      loop()
      // Shared end-of-source cleanup: stops the lip loop, clears
      // `current` / `playResolve`, fires the onEnd lip callback, then
      // resolves the await. Used by both the natural onended path and
      // the source.start failure path so reset() can rely on either
      // one to unblock the drain loop.
      const finish = (): void => {
        cancelAnimationFrame(raf)
        if (this.current === source) this.current = null
        this.lip?.setMouthOpen(0)
        this.lip?.onEnd?.()
        if (this.playResolve === resolve) this.playResolve = null
        resolve()
      }
      source.onended = finish
      this.playResolve = resolve
      try {
        source.start()
      } catch (e) {
        bus.emit('ui:toast', {
          text: `语音播放失败: ${errorMessage(e)}`,
          durationMs: TOAST_DURATION_ERROR_MS,
        })
        log.warn({ err: e }, 'source.start failed')
        source.disconnect()
        finish()
      }
    })
  }

  private async loadSegment(seg: Segment): Promise<AudioBuffer> {
    const key = JSON.stringify(seg.preset) + '|' + seg.text
    const cached = cache.get(key)
    if (cached) return cached
    let ab: ArrayBuffer
    try {
      const stream = await tts(seg.text, seg.preset)
      ab = await readTTSStream(stream)
      const buf = await getCtx().decodeAudioData(ab.slice(0))
      if (cache.size >= CACHE_MAX) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(key, buf)
      return buf
    } catch (e) {
      bus.emit('ui:toast', {
        text: `语音合成失败: ${errorMessage(e)}`,
        durationMs: TOAST_DURATION_ERROR_MS,
        onRetry: () => {
          this.loadSegment(seg).catch(() => {})
        },
      })
      throw e
    }
  }
}

export const ttsQueue = new TTSQueue()

/** Drop every cached AudioBuffer. Use on persona swap or explicit refresh
 *  — most call sites don't need this since loadSegment evicts LRU on insert. */
export function clearTtsCache(): void {
  cache.clear()
}

function sliceSentences(text: string): { complete: string[]; remainder: string } {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '。' || c === '！' || c === '？' || c === '.' || c === '!' || c === '?' || c === '\n') {
      out.push(text.slice(0, i + 1))
      text = text.slice(i + 1)
      i = 0
      continue
    }
    i++
  }
  return { complete: out, remainder: text }
}
