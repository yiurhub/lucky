import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// TTS streaming queue — owns the playback path so multiple TTS requests can
// never overlap.
//
// One queue, one segment at a time. As tokens stream in, the queue slices
// complete sentences and plays them sequentially, in one of the two arms
// hermes' speaker owns:
//
//  - a chunked PCM engine (`audio/pcm; rate=…`) plays the bytes as they land,
//    through an AudioWorklet ring — hermes' `_StreamerPlayback` writing straight
//    into a sounddevice OutputStream, and the arm that starts audio on the
//    first sentence's first chunk;
//  - every other engine is synthesized and decoded whole before it starts —
//    hermes' `_SyncSentencePipeline` / "providers with no chunked API ... get
//    per-sentence playback via the sync path" (edge, lucky's default engine).
//
// `reset()` (called on a new user turn) stops the segment's
// audio, clears pending segments, AND bumps a generation counter so any
// in-flight `play()` that just finished loading its audio bails out
// before scheduling playback — what guarantees no overlap.
//
// AudioContext is created lazily on first use; environments without Web
// Audio (tests, headless) skip playback.

import { tts, readTTSStream, type TtsOptions, type TTSStream } from '@lucky/client-runtime/core/api-client.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { TOAST_DURATION_ERROR_MS } from '@lucky/client-runtime/core/config.js'
import { getChatSnapshot } from '@lucky/client-runtime/stores/chat-selector.js'
import createLog from '@lucky/client-runtime/logging.js'
// `?worker&url` is the only suffix that compiles the TS and emits it as a
// standalone chunk — the same import the mic path uses for its worklet.
import pcmPlayerUrl from './pcm-worklet.ts?worker&url'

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

/** Interruption latch — hermes `tools/tts_streaming.py:44`: a barge-in on a
 *  spoken reply marks it, the next turn's send takes it and prepends this note
 *  to the model-bound message (API-call local, never persisted). The TTL keeps
 *  a stale barge from annotating an unrelated message minutes later. */
export const SPEECH_INTERRUPTED_NOTE =
  '[Note: the user interrupted your previous spoken reply before it finished.]'
const INTERRUPT_TTL_MS = 120_000
let interruptedAt: number | null = null

/** Pop the latch; true when a barge-in happened within the TTL. */
export function takeSpeechInterrupted(): boolean {
  const at = interruptedAt
  interruptedAt = null
  return at !== null && Date.now() - at < INTERRUPT_TTL_MS
}

/** What the pet paints while the voice is the clock: the raw character offset
 *  in the streamed reply the voice has reached. The bubble renders the markdown
 *  prefix up to it, so formatting and newlines stay intact. */
export interface TtsSpeechState {
  /** Raw offset the voice has reached (markdown prefix to paint). */
  revealTo: number
  /** Raw range of the segment sounding now — the only text that animates. */
  currentStart: number | null
  currentEnd: number | null
}

interface Segment {
  text: string
  /** Raw stream range of the segment; rawEnd is the reveal frontier once it
   *  starts sounding. */
  rawStart: number
  rawEnd: number
  /** The knobs this segment is spoken with — captured when it was queued, so
   *  a slider moved mid-reply doesn't retroactively change the audio. */
  opts: TtsOptions
  /** Nothing speakable after cleaning (a table rule, code fence, emoji): the
   *  queue advances the reveal without a synthesis call, so no API error and
   *  no error toast. */
  skip?: boolean
}

/** Speech form of one prose segment: markdown structure and other unspeakable
 *  noise removed. Returns '' when nothing speakable remains. */
function cleanSpeech(text: string): string {
  const s = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\p{Extended_Pictographic}️]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return /[\p{L}\p{N}]/u.test(s) ? s : ''
}

/** One segment's playback: a single gain node every producer of the segment
 *  connects through, plus whatever is producing it. A segment owns these rather
 *  than one `current` source — a sentence with several sources (a repeat) is
 *  many nodes, and stop() has to silence all of them. */
interface Voice {
  gain: GainNode
  sources: AudioBufferSourceNode[]
  /** Set by the PCM arm: the worklet holding the ring, and the reader feeding
   *  it — stop() has to poke both. */
  pcm?: PcmVoice
}

interface PcmVoice {
  node: AudioWorkletNode
  reader: ReadableStreamDefaultReader<Uint8Array>
}

/** One segment's audio, in whichever arm the engine answered with: raw PCM
 *  still arriving, or a buffer decoded whole. */
type SegmentAudio =
  | { kind: 'pcm'; stream: TTSStream; rate: number; channels: number }
  | { kind: 'buffer'; buffer: AudioBuffer }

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

// The PCM arm's own context, opened at the stream's declared rate: this
// window's equivalent of hermes opening its device at `streamer.sample_rate`
// (`_create_output_stream`), so one ring frame is one output frame and nothing
// resamples between the wire and the speaker. Reopened when a response
// declares a different rate.
let pcmCtx: AudioContext | null = null
let pcmRate = 0
async function getPcmCtx(rate: number): Promise<AudioContext> {
  if (pcmCtx && pcmRate === rate) return pcmCtx
  if (pcmCtx) {
    const old = pcmCtx
    pcmCtx = null
    void old.close().catch(() => undefined)
  }
  const c = new AudioContext({ sampleRate: rate })
  try {
    await c.audioWorklet.addModule(pcmPlayerUrl)
  } catch (e) {
    void c.close().catch(() => undefined)
    throw e
  }
  pcmCtx = c
  pcmRate = rate
  return c
}

const cache = new Map<string, AudioBuffer>()
// LRU cap — long sessions would otherwise pin every distinct (options, sentence)
// AudioBuffer forever; eviction kicks in once we exceed the cap and drops the
// oldest entry. Map preserves insertion order, so the first key is the oldest.
const CACHE_MAX = 200

class TTSQueue {
  private pending: Segment[] = []
  private tail = ''
  /** The segment playing right now (null when the queue is between
   *  segments) — what reset() stops. */
  private voice: Voice | null = null
  /** Bumped on every `reset()`. Each play() captures the current
   *  generation and bails out if it changed during the load — this is
   *  what makes reset() race-free against an in-flight TTS fetch. */
  private generation = 0
  /** True while a drain() loop is running. pushText/flush return early
   *  when busy and let the active loop pick up the new segments;
   *  avoids two drain loops racing on the same pending queue. */
  private draining = false
  private lip: LipSyncHandle | null = null
  /** Resolvers waiting for the queue to run dry (the speech-synced bubble
   *  hold). One drain pass resolves them all. */
  private idleWaiters: Array<() => void> = []
  /** Characters pushed into the queue (the streamed reply's offset base) and
   *  the raw frontier the last started segment ends at. */
  private rawTotal = 0
  private revealTo = 0
  private currentStart: number | null = null
  private currentEnd: number | null = null
  private speechListeners = new Set<(state: TtsSpeechState | null) => void>()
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
    const old = this.voice
    // A barge-in: the user cut audible speech — a segment playing or segments
    // still queued. Marked before that state is cleared, and only then; a
    // reset with nothing audible is just a new turn.
    if (old !== null || this.pending.length > 0) interruptedAt = Date.now()
    this.voice = null
    this.pending = []
    this.tail = ''
    // A new turn ends the previous reply's speech hold now, not on the old
    // drain loop's unwind (which may still be awaiting a synthesis fetch).
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
    this.clearSpeech()
    this.lip?.setMouthOpen(0)
    try {
      await getCtx().resume()
    } catch {
      /* no user gesture yet */
    }
    if (!old) return
    this.stopVoice(old)
    // Unblock the drain loop now — without this, drain stays stuck in
    // `await playSegment` (draining stays true) and every future
    // pushText/flush early-returns. We can't replace source.onended to
    // await natural silence (that wedges playSegment's own await on the
    // same source), so we resolve playSegment directly.
    this.playResolve?.()
    this.playResolve = null
    await new Promise<void>(resolve => setTimeout(resolve, RESET_SETTLE_MS))
  }

  /** Stop everything one segment has playing: every source it scheduled. Each
   *  source's own `onended` then unwinds the segment (its promise resolves), so
   *  nothing is left waiting. */
  private stopVoice(voice: Voice): void {
    for (const source of voice.sources) {
      try {
        source.stop()
      } catch {
        /* already stopped, or never started */
      }
    }
    const pcm = voice.pcm
    if (pcm) {
      // The worklet zeroes its ring on the next quantum; cancelling the reader
      // unwedges one parked on a read, and the stop message wakes one parked on
      // a credit. Either way playPcm's own unwind still runs.
      try {
        pcm.node.port.postMessage({ type: 'stop' })
      } catch {
        /* port already gone */
      }
      void pcm.reader.cancel().catch(() => undefined)
    }
  }

  /** Push streamed text. The queue slices off complete sentences and
   *  enqueues them with the options the reply is spoken with. A sentence
   *  boundary is any of `。！？.!?\n`, but only once the head reaches the
   *  user's minimum sentence length; the rest stays in the tail until the
   *  next push or `flush()`. Long tails (>= MAX_TAIL_CHARS since the last
   *  boundary) are force-split so a reply that never closes a sentence
   *  still plays. */
  pushText(chunk: string, opts: TtsOptions): void {
    if (!chunk) return
    this.rawTotal += chunk.length
    this.tail += chunk
    const tailStart = this.rawTotal - this.tail.length
    const segs = sliceSentences(this.tail, getChatSnapshot().ttsMinSegmentChars)
    if (segs.complete.length > 0) {
      // One raw range PER sentence. `sliceSentences` returns exact, untrimmed
      // prefixes, so cumulative lengths are the source positions; a batch
      // range revealed every sentence in it the moment the first one played.
      let cursor = tailStart
      for (const sentence of segs.complete) {
        this.enqueue([sentence], opts, cursor, cursor + sentence.length)
        cursor += sentence.length
      }
      this.tail = segs.remainder
    }
    if (this.tail.length >= MAX_TAIL_CHARS) {
      const splitStart = this.rawTotal - this.tail.length
      const lead = this.tail.length - this.tail.trimStart().length
      this.enqueue([this.tail.trim()], opts, splitStart + lead, this.rawTotal)
      this.tail = ''
    }
    void this.drain()
  }

  /** Flush the tail as a final segment. Call when the AI stream ends. */
  flush(opts: TtsOptions): void {
    const text = this.tail.trim()
    const lead = this.tail.length - this.tail.trimStart().length
    const tailStart = this.rawTotal - this.tail.length + lead
    this.tail = ''
    if (text) this.enqueue([text], opts, tailStart, this.rawTotal)
    void this.drain()
  }

  /** Bind the lip-sync handle (mouth + idle callbacks). Pass `null` to
   *  detach (e.g. when the pet unmounts). */
  setLipSync(handle: LipSyncHandle | null): void {
    this.lip = handle
  }

  /** Observe what the voice has reached. Fires on every segment boundary and
   *  clears when the queue runs dry or a new turn resets it. */
  onSpeaking(listener: (state: TtsSpeechState | null) => void): () => void {
    this.speechListeners.add(listener)
    listener(this.speechState())
    return () => { this.speechListeners.delete(listener) }
  }

  private speechState(): TtsSpeechState | null {
    return this.revealTo > 0
      ? { revealTo: this.revealTo, currentStart: this.currentStart, currentEnd: this.currentEnd }
      : null
  }

  private publishSpeech(): void {
    const state = this.speechState()
    for (const listener of this.speechListeners) listener(state)
  }

  private clearSpeech(): void {
    this.rawTotal = 0
    this.revealTo = 0
    this.currentStart = null
    this.currentEnd = null
    this.publishSpeech()
  }

  /** Raw stream offset pushed so far — the base a new bubble's reveal slices
   *  from (the queue spans the whole turn, a bubble only part of it). */
  get rawOffset(): number {
    return this.rawTotal
  }

  /** The turn is over and its speech has played out: drop the synced view so
   *  the bubble can paint the full formatted reply before it clears. */
  endSpeech(): void {
    this.clearSpeech()
  }

  /** Whether audio is queued, playing, or still sitting in the unflushed tail. */
  get busy(): boolean {
    return this.draining || this.pending.length > 0 || this.tail.trim() !== ''
  }

  /** Resolve once everything queued has played out — or a reset() stopped it
   *  (a new user turn ends the previous reply's hold too). */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve()
    return new Promise<void>((resolve) => { this.idleWaiters.push(resolve) })
  }

  private notifyIdle(): void {
    if (this.busy) return
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  private enqueue(texts: string[], opts: TtsOptions, rawStart: number, rawEnd: number): void {
    for (const t of texts) {
      const text = cleanSpeech(t)
      this.pending.push({ text, rawStart, rawEnd, opts, skip: text === '' })
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      while (this.pending.length > 0) {
        const seg = this.pending.shift()
        if (seg === undefined) break
        if (seg.skip) {
          this.revealTo = Math.max(this.revealTo, seg.rawEnd)
          this.publishSpeech()
          continue
        }
        const myGen = this.generation
        let sound: SegmentAudio
        try {
          sound = await this.loadSegment(seg)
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
          // The voice reaches this segment: advance the reveal frontier before
          // playback so the bubble paints the markdown prefix being spoken.
          this.revealTo = Math.max(this.revealTo, seg.rawEnd)
          this.currentStart = seg.rawStart
          this.currentEnd = seg.rawEnd
          this.publishSpeech()
          await this.playSegment(sound, myGen)
        } catch (e) {
          log.warn({ err: e }, 'playSegment failed')
        } finally {
          this.currentStart = null
          this.currentEnd = null
          this.publishSpeech()
        }
      }
    } finally {
      this.draining = false
      this.notifyIdle()
    }
  }

  /** Play one segment's audio. Resolves when it has played out — or when
   *  reset() stopped it, which is the same unwind. */
  private async playSegment(sound: SegmentAudio, gen: number): Promise<void> {
    if (this.generation !== gen) return
    // The PCM arm needs a context opened at the rate it was told to speak at;
    // the buffer arm decodes into whatever rate this window's context runs at.
    const audio = sound.kind === 'pcm' ? await getPcmCtx(sound.rate) : getCtx()
    if (this.generation !== gen) return
    // Best-effort resume: ctx.state can be 'suspended' before the first
    // user gesture, after the window blurs, or after a long idle. We
    // still create + start the producer — a source.start() on a suspended
    // ctx queues the playback and fires onended when ctx eventually
    // resumes (i.e. the next user interaction), and a PCM reader simply
    // parks on its first credit until the ring starts draining.
    if (audio.state !== 'running') {
      try {
        await audio.resume()
      } catch {
        /* no user gesture yet — start() will queue */
      }
      if (this.generation !== gen) return
    }
    await new Promise<void>((resolve) => {
      const analyser = audio.createAnalyser()
      analyser.fftSize = LIP_FFT_SIZE
      // One gain per segment: the segment's source lands here, then the
      // analyser (which drives the lip sync) and the destination.
      const gain = audio.createGain()
      gain.connect(analyser)
      analyser.connect(audio.destination)
      const voice: Voice = { gain, sources: [] }
      this.voice = voice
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
      // Shared end-of-segment cleanup: stops the lip loop, clears
      // `voice` / `playResolve`, fires the onEnd lip callback, then resolves
      // the await. Every ending path runs it — a source's own onended, a start
      // failure, a stream failure, reset() — so the drain loop is never left
      // waiting. Idempotent because reset() resolves `playResolve` itself and
      // the arm's own unwind then runs behind it.
      let done = false
      const finish = (): void => {
        if (done) return
        done = true
        cancelAnimationFrame(raf)
        if (this.voice === voice) this.voice = null
        this.lip?.setMouthOpen(0)
        this.lip?.onEnd?.()
        if (this.playResolve === resolve) this.playResolve = null
        resolve()
      }
      this.playResolve = resolve
      if (sound.kind === 'pcm') {
        void this.playPcm(sound, audio, gain, voice, gen, finish)
        return
      }
      const source = audio.createBufferSource()
      source.buffer = sound.buffer
      source.connect(gain)
      voice.sources.push(source)
      source.onended = finish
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

  /** The PCM arm: push the response's bytes into the worklet's ring as it
   *  drains them. Resolves through `finish` once the response ended and the
   *  ring has played out — or as soon as reset() stopped the segment. */
  private async playPcm(
    sound: { stream: TTSStream; channels: number },
    audio: AudioContext,
    gain: GainNode,
    voice: Voice,
    gen: number,
    finish: () => void,
  ): Promise<void> {
    const reader = sound.stream.body.getReader()
    try {
      const node = new AudioWorkletNode(audio, 'pcm-player')
      node.connect(gain)
      voice.pcm = { node, reader }
      // The reader's view of the ring, kept on one holder because the worklet's
      // messages are what move it: `free` is the room it last reported (the
      // reader parks until a credit lands — this side of hermes' bounded
      // per-sentence chunk queue, so a slow drain throttles the read instead of
      // growing a backlog), `drained` the end of playback, `wake` whoever is
      // parked on either.
      const ring: { free: number; drained: boolean; wake: (() => void) | null } = {
        free: 0,
        drained: false,
        wake: null,
      }
      node.port.onmessage = (e: MessageEvent): void => {
        const m = e.data as { type: string; free?: number }
        if (m.type === 'credit') ring.free = m.free ?? 0
        else if (m.type === 'drained') ring.drained = true
        else if (m.type === 'overflow') log.warn('PCM ring overflow — oldest audio dropped')
        const w = ring.wake
        ring.wake = null
        w?.()
      }
      const wait = (): Promise<void> =>
        new Promise<void>((resolve) => {
          ring.wake = resolve
        })
      // s16le, little-endian, interleaved — the wire format the streaming
      // engine answers in. An odd byte can straddle two chunks; carry it.
      let carry = new Uint8Array(0)
      while (this.generation === gen) {
        const { value, done } = await reader.read()
        if (done) break
        let bytes = value
        if (carry.length > 0) {
          bytes = new Uint8Array(carry.length + value.length)
          bytes.set(carry)
          bytes.set(value, carry.length)
        }
        const frame = 2 * sound.channels
        const whole = bytes.length - (bytes.length % frame)
        carry = bytes.slice(whole)
        if (whole === 0) continue
        const samples = pcmToFloat(bytes, whole, sound.channels)
        while (ring.free < samples.length && this.generation === gen) await wait()
        if (this.generation !== gen) break
        const frames = samples.length
        node.port.postMessage({ type: 'chunk', samples }, [samples.buffer])
        ring.free -= frames
      }
      if (this.generation === gen) {
        node.port.postMessage({ type: 'end' })
        while (!ring.drained && this.generation === gen) await wait()
      }
    } catch (e) {
      // reset() cancels the reader, so a parked read rejects — that is the
      // stop, not a failed response; reset() already unwound the segment.
      if (this.generation === gen) log.warn({ err: e }, 'PCM playback failed')
    } finally {
      finish()
    }
  }

  /** Resolve one segment's audio: a cache hit, else the response in whichever
   *  arm its Content-Type announces. A PCM response stays live — decoding it
   *  whole would give back the whole-sentence latency the streaming arm exists
   *  to remove — and so is never cached. Every other engine is drained and
   *  decoded in one piece; `decodeAudioData` covers whatever it returns, since
   *  the engine and the format are the backend's choice, not this window's. */
  private async loadSegment(seg: Segment): Promise<SegmentAudio> {
    const key = JSON.stringify(seg.opts) + '|' + seg.text
    const cached = cache.get(key)
    if (cached) return { kind: 'buffer', buffer: cached }
    try {
      const res = await tts(seg.text, seg.opts)
      const pcm = res.pcm
      if (pcm) return { kind: 'pcm', stream: res, rate: pcm.rate, channels: pcm.channels }
      return { kind: 'buffer', buffer: await this.decodeWhole(res, key) }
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

  /** Drain a response and decode it in one piece, keeping the result under the
   *  segment's key so a repeat of the same sentence costs no synthesis. */
  private async decodeWhole(stream: TTSStream, key: string): Promise<AudioBuffer> {
    const buffer = await getCtx().decodeAudioData((await readTTSStream(stream)).slice(0))
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(key, buffer)
    return buffer
  }
}

export const ttsQueue = new TTSQueue()

/** Drop every cached AudioBuffer. Use on persona swap or explicit refresh
 *  — most call sites don't need this since loadSegment evicts LRU on insert. */
export function clearTtsCache(): void {
  cache.clear()
}

/** s16le bytes → mono floats. Each frame is averaged across its channels: the
 *  wire is mono (hermes plays the same bytes to a mono device), and a stereo
 *  engine's pair must not come out at half scale. 32768 keeps +1.0 in range. */
function pcmToFloat(bytes: Uint8Array, length: number, channels: number): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, length)
  const frames = length / (2 * channels)
  const out = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < channels; c++) sum += view.getInt16((i * channels + c) * 2, true)
    out[i] = sum / channels / 32768
  }
  return out
}

/** Cut complete sentences, keeping a boundary whose head is shorter than
 *  *minLen* characters open — the fragment rides with the next sentence
 *  (hermes `SentenceChunker.feed`, tools/tts_streaming.py:88), so a
 *  two-character opener never becomes its own synthesis request. */
function sliceSentences(text: string, minLen: number): { complete: string[]; remainder: string } {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '。' || c === '！' || c === '？' || c === '.' || c === '!' || c === '?' || c === '\n') {
      if (text.slice(0, i + 1).trim().length < minLen) {
        i++
        continue
      }
      out.push(text.slice(0, i + 1))
      text = text.slice(i + 1)
      i = 0
      continue
    }
    i++
  }
  return { complete: out, remainder: text }
}
