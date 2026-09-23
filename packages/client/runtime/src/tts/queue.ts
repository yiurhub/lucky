import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// TTS streaming queue — owns the single AudioContext playback path so
// multiple TTS requests can never overlap.
//
// One queue, one AudioContext, one segment at a time. As tokens stream in,
// the queue slices complete sentences and plays them sequentially — an MP3
// segment decoded chunk by chunk while it still arrives, anything else
// buffered whole. `reset()` (called on a new user turn) stops the segment's
// audio, clears pending segments, AND bumps a generation counter so any
// in-flight `play()` that just finished loading its audio bails out
// before scheduling playback — what guarantees no overlap.
//
// AudioContext is created lazily on first use; environments without Web
// Audio (tests, headless) skip playback.

import { tts, readTTSStream, type TTSStream } from '@lucky/client-runtime/core/api-client.js'
import { parseMp3Format, type Mp3Format } from './mp3.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { TOAST_DURATION_ERROR_MS } from '@lucky/client-runtime/core/config.js'
import { getChatSnapshot } from '@lucky/client-runtime/stores/chat-selector.js'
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

interface Segment {
  text: string
  preset: Record<string, unknown>
}

/** One segment's audio: a whole decoded buffer (a cache hit, or a response
 *  that is not an MP3 stream), or the MP3 stream itself with its first chunk
 *  already read — the format lives in that chunk's frame header. */
type SegmentAudio =
  | { kind: 'buffer'; buffer: AudioBuffer }
  | { kind: 'stream'; stream: ReadableStream<Uint8Array>; head: Uint8Array; format: Mp3Format }

/** One segment's playback: a single gain node every source of the segment
 *  connects through, the sources still scheduled, and the decoder feeding a
 *  streamed segment. A segment owns these rather than one `current` source —
 *  a streamed sentence is many sources started as its frames decode. */
interface Voice {
  gain: GainNode
  sources: AudioBufferSourceNode[]
  decoder: AudioDecoder | null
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

  /** Stop everything one segment has playing: every scheduled source, and the
   *  decoder still feeding a streamed one. Each source's own `onended` then
   *  unwinds the segment (its promise resolves), so nothing is left waiting. */
  private stopVoice(voice: Voice): void {
    for (const source of voice.sources) {
      try {
        source.stop()
      } catch {
        /* already stopped, or never started */
      }
    }
    try {
      voice.decoder?.close()
    } catch {
      /* already closed */
    }
  }

  /** Push streamed text. The queue slices off complete sentences and
   *  enqueues them with the resolved preset. A sentence boundary is any
   *  of `。！？.!?\n`, but only once the head reaches the user's minimum
   *  sentence length; the rest stays in the tail until the next push
   *  or `flush()`. Long tails (>= MAX_TAIL_CHARS since the last
   *  boundary) are force-split so a reply that never closes a sentence
   *  still plays. */
  pushText(chunk: string, preset: Record<string, unknown>): void {
    if (!chunk) return
    this.tail += chunk
    const segs = sliceSentences(this.tail, getChatSnapshot().ttsMinSegmentChars)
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
          await this.playSegment(sound, myGen)
        } catch (e) {
          log.warn({ err: e }, 'playSegment failed')
        }
      }
    } finally {
      this.draining = false
    }
  }

  /** Play one segment: a whole buffer as a single source, or an MP3 stream
   *  decoded as it arrives. Resolves when the audio has played out — or when
   *  reset() stopped it, which is the same unwind. */
  private async playSegment(sound: SegmentAudio, gen: number): Promise<void> {
    if (this.generation !== gen) return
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
      const analyser = audio.createAnalyser()
      analyser.fftSize = LIP_FFT_SIZE
      // One gain per segment: every source of a streamed segment lands here,
      // then the analyser (lip-sync, unchanged) and the destination.
      const gain = audio.createGain()
      gain.connect(analyser)
      analyser.connect(audio.destination)
      const voice: Voice = { gain, sources: [], decoder: null }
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
      // failure, a decoder failure, reset() — so the drain loop is never left
      // waiting.
      const finish = (): void => {
        cancelAnimationFrame(raf)
        if (this.voice === voice) this.voice = null
        this.lip?.setMouthOpen(0)
        this.lip?.onEnd?.()
        if (this.playResolve === resolve) this.playResolve = null
        resolve()
      }
      this.playResolve = resolve
      if (sound.kind === 'stream') {
        void this.playStream(sound, voice, gen).then(finish, (e: unknown) => {
          bus.emit('ui:toast', {
            text: `语音播放失败: ${errorMessage(e)}`,
            durationMs: TOAST_DURATION_ERROR_MS,
          })
          log.warn({ err: e }, 'stream decode failed')
          finish()
        })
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

  /** Decode one MP3 stream frame by frame and schedule each frame the moment
   *  it comes out, so speech starts while the sentence is still arriving.
   *  Chunk boundaries are the network's, not frame boundaries — the decoder is
   *  expected to carry a frame across them; a codec or rate it refuses
   *  surfaces as this segment rejecting (the queue logs it, toasts, and moves
   *  on) rather than as a wedged drain. */
  private async playStream(
    sound: Extract<SegmentAudio, { kind: 'stream' }>,
    voice: Voice,
    gen: number,
  ): Promise<void> {
    const audio = getCtx()
    let decoderError: unknown
    // Chunk timestamps are bookkeeping — scheduling reads AudioData.duration
    // off each decoded frame — but the decoder wants a moving timeline.
    let fedUs = 0
    /** When the next frame is due; 0 means "now", for the first one. */
    let nextStart = 0
    let lastEnded = Promise.resolve()
    const decoder = new AudioDecoder({
      output: (frame) => {
        // reset() mid-stream: drop the frame instead of scheduling audio for a
        // turn that is over.
        if (this.generation !== gen) {
          frame.close()
          return
        }
        // The frame's own rate is the stream's true rate; the context
        // resamples a buffer that disagrees with it.
        const buffer = audio.createBuffer(frame.numberOfChannels, frame.numberOfFrames, frame.sampleRate)
        for (let ch = 0; ch < frame.numberOfChannels; ch++) {
          frame.copyTo(buffer.getChannelData(ch), { planeIndex: ch, format: 'f32-planar' })
        }
        const at = nextStart === 0 ? audio.currentTime : Math.max(nextStart, audio.currentTime)
        const source = audio.createBufferSource()
        source.buffer = buffer
        source.connect(voice.gain)
        source.start(at)
        voice.sources.push(source)
        lastEnded = new Promise<void>((ended) => {
          source.onended = () => {
            // Drop what has played so a long sentence does not accumulate one
            // dead node per frame.
            const i = voice.sources.indexOf(source)
            if (i >= 0) voice.sources.splice(i, 1)
            ended()
          }
        })
        nextStart = at + frame.duration / 1e6
        fedUs = frame.timestamp + frame.duration
        frame.close()
      },
      error: (e) => {
        decoderError = e
      },
    })
    voice.decoder = decoder
    decoder.configure({
      codec: 'mp3',
      sampleRate: sound.format.sampleRate,
      numberOfChannels: sound.format.channels,
    })
    const reader = sound.stream.getReader()
    try {
      decoder.decode(new EncodedAudioChunk({ type: 'key', data: sound.head, timestamp: fedUs }))
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (this.generation !== gen) {
          await reader.cancel().catch(() => undefined)
          return
        }
        decoder.decode(new EncodedAudioChunk({ type: 'key', data: value, timestamp: fedUs }))
      }
    } finally {
      reader.releaseLock()
    }
    try {
      await decoder.flush()
    } catch (e) {
      // The decoder's own error names more than flush()'s generic one.
      throw decoderError ?? e
    } finally {
      try {
        decoder.close()
      } catch {
        /* reset() closed it first */
      }
    }
    await lastEnded
  }

  /** Resolve one segment's audio. A cache hit or a non-MP3 response is
   *  decoded whole — Web Audio's `decodeAudioData` covers whatever an engine
   *  returns, and only some of them are MP3; an MP3 response is handed back as
   *  its stream for the caller to decode as it arrives. */
  private async loadSegment(seg: Segment): Promise<SegmentAudio> {
    const key = JSON.stringify(seg.preset) + '|' + seg.text
    const cached = cache.get(key)
    if (cached) return { kind: 'buffer', buffer: cached }
    try {
      const stream = await tts(seg.text, seg.preset)
      // The default engine's MP3 is the one format lucky can start on early,
      // and the frame header carries the rate its decoder must be configured
      // with. Every other response — and a browser without WebCodecs — takes
      // the whole-buffer path.
      if (stream.contentType.startsWith('audio/mpeg') && typeof AudioDecoder !== 'undefined') {
        const [probe, rest] = stream.body.tee()
        const reader = probe.getReader()
        const { value } = await reader.read()
        reader.releaseLock()
        await probe.cancel()
        const format = value ? parseMp3Format(value) : undefined
        if (value && format) return { kind: 'stream', stream: rest, head: value, format }
        return { kind: 'buffer', buffer: await this.decodeWhole({ ...stream, body: rest }, key) }
      }
      return { kind: 'buffer', buffer: await this.decodeWhole(stream, key) }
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

  /** Drain a stream and decode it in one piece — the only path that produces
   *  a whole AudioBuffer, so the only one the LRU caches; a streamed segment
   *  has nothing whole to keep. */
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
