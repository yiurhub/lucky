// TTS streaming queue — token text in, speech-aligned audio and lip sync out.
//
// Text arrives as the model streams it. Complete sentences are synthesized
// concurrently (bounded pool) and scheduled back-to-back on one Web Audio
// clock, so playback starts on the first sentence while the reply is still
// streaming and later sentences queue ahead without gaps. Each segment is
// synthesized to a complete AudioBuffer (with retries) before it is scheduled:
// a truncated network stream never leaks partial audio into the timeline, and
// failed segments keep their place instead of skipping ahead. Each scheduled
// buffer carries its raw text range, so the bubble's reveal/highlight and the
// mouth animation follow the audio clock rather than the token arrival rate.

import { tts, readTTSStream, type TtsOptions } from '@lucky/client-runtime/core/api-client.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { TOAST_DURATION_ERROR_MS } from '@lucky/client-runtime/core/config.js'
import { getChatSnapshot } from '@lucky/client-runtime/stores/chat-selector.js'
import createLog from '@lucky/client-runtime/logging.js'
import { cleanSpeech, sliceSpeech } from './segment.js'

const log = createLog('tts')

/** Seconds of schedule lead, so the first samples are never clipped. */
const LEAD_SECONDS = 0.03
/** Sentences synthesized concurrently ahead of playback. */
const SYNTH_CONCURRENCY = 3
/** Attempts per sentence before reporting failure and holding its place. */
const SYNTH_ATTEMPTS = 3
const RETRY_DELAY_MS = 300
/** Force-split a tail longer than this when no sentence boundary lands. */
const MAX_TAIL_CHARS = 64
/** Analyser FFT size and RMS-to-mouth gain (same lip-sync mapping as before). */
const LIP_FFT_SIZE = 256
const LIP_GAIN = 4
const CACHE_MAX = 64
const INT16_RANGE = 32_768
/** Silence held for a failed segment: ~6 characters per second of speech. */
const SILENCE_CHARS_PER_SECOND = 6

/** Interruption latch — a barge-in marks the spoken reply so the next user
 *  message carries a one-shot note. */
export const SPEECH_INTERRUPTED_NOTE =
  '[Note: the user interrupted your previous spoken reply before it finished.]'
const INTERRUPT_TTL_MS = 120_000
let interruptedAt: number | null = null

export function takeSpeechInterrupted(): boolean {
  const at = interruptedAt
  interruptedAt = null
  return at !== null && Date.now() - at < INTERRUPT_TTL_MS
}

export interface TtsSpeechState {
  revealTo: number
  current: string | null
}

export interface LipSyncHandle {
  setMouthOpen: (v: number) => void
  onStart?: () => void
  onEnd?: () => void
}

interface Job {
  seq: number
  raw: string
  text: string
  rawEnd: number
  opts: TtsOptions
  skip: boolean
  failed: boolean
  done: boolean
  audio: AudioBuffer | null
}

interface ScheduledAudio {
  start: number
  end: number
  raw: string
  rawEnd: number
}

let audioCtx: AudioContext | null = null
let masterGain: GainNode | null = null
let analyserNode: AnalyserNode | null = null

function getCtx(): AudioContext {
  if (!audioCtx) {
    audioCtx = new AudioContext()
    masterGain = audioCtx.createGain()
    analyserNode = audioCtx.createAnalyser()
    analyserNode.fftSize = LIP_FFT_SIZE
    masterGain.connect(analyserNode)
    analyserNode.connect(audioCtx.destination)
  }
  return audioCtx
}

const decodeCache = new Map<string, AudioBuffer>()

class TTSQueue {
  private tail = ''
  private rawTotal = 0
  private revealTo = 0
  private current: string | null = null
  private generation = 0
  private nextSeq = 0
  private headSeq = 0
  private jobs = new Map<number, Job>()
  private fetchQueue: Job[] = []
  private loading = 0
  private controllers = new Map<number, AbortController>()
  private timeline: ScheduledAudio[] = []
  private sources = new Set<AudioBufferSourceNode>()
  private endAt = 0
  private speechTimer: ReturnType<typeof setTimeout> | undefined
  private idleWaiters: Array<() => void> = []
  private speechListeners = new Set<(state: TtsSpeechState | null) => void>()
  private lip: LipSyncHandle | null = null
  private lipActive = false
  private lipRaf = 0

  reset(): Promise<void> {
    const hadWork = this.jobs.size > 0 || this.timeline.length > 0 || this.tail.trim() !== ''
    this.generation++
    if (hadWork) interruptedAt = Date.now()
    this.tail = ''
    this.jobs.clear()
    this.fetchQueue = []
    this.loading = 0
    this.headSeq = this.nextSeq
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
    if (this.speechTimer !== undefined) clearTimeout(this.speechTimer)
    this.speechTimer = undefined
    for (const source of this.sources) {
      try { source.stop() } catch { /* already ended */ }
    }
    this.sources.clear()
    this.timeline = []
    this.endAt = 0
    this.stopLip()
    this.clearSpeech()
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
    if (audioCtx) void audioCtx.resume().catch(() => undefined)
    return Promise.resolve()
  }

  pushText(chunk: string, opts: TtsOptions): void {
    if (!chunk) return
    this.rawTotal += chunk.length
    this.tail += chunk
    const tailStart = this.rawTotal - this.tail.length
    const minLen = getChatSnapshot().ttsMinSegmentChars
    const { complete, remainder } = sliceSpeech(this.tail, minLen)
    let cursor = tailStart
    for (const raw of complete) {
      cursor += raw.length
      this.enqueue(raw, opts, cursor)
    }
    this.tail = remainder
    if (this.tail.length >= MAX_TAIL_CHARS) {
      let split = this.tail.lastIndexOf(' ', MAX_TAIL_CHARS - 1)
      if (split < MAX_TAIL_CHARS >> 1) split = MAX_TAIL_CHARS
      const raw = this.tail.slice(0, split)
      this.tail = this.tail.slice(split)
      this.enqueue(raw, opts, this.rawTotal - this.tail.length)
    }
    this.pump()
  }

  flush(opts: TtsOptions): void {
    const raw = this.tail
    this.tail = ''
    if (raw.trim()) this.enqueue(raw, opts, this.rawTotal)
    this.pump()
  }

  setLipSync(handle: LipSyncHandle | null): void {
    this.lip = handle
  }

  onSpeaking(listener: (state: TtsSpeechState | null) => void): () => void {
    this.speechListeners.add(listener)
    listener(this.speechState())
    return () => { this.speechListeners.delete(listener) }
  }

  get rawOffset(): number {
    return this.rawTotal
  }

  endSpeech(): void {
    this.clearSpeech()
  }

  get busy(): boolean {
    return this.jobs.size > 0 || this.timeline.length > 0 || this.tail.trim() !== ''
  }

  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve()
    return new Promise<void>((resolve) => { this.idleWaiters.push(resolve) })
  }

  private speechState(): TtsSpeechState | null {
    return this.revealTo > 0 ? { revealTo: this.revealTo, current: this.current } : null
  }

  private publishSpeech(): void {
    const state = this.speechState()
    for (const listener of this.speechListeners) listener(state)
  }

  private clearSpeech(): void {
    this.rawTotal = 0
    this.revealTo = 0
    this.current = null
    this.publishSpeech()
  }

  private enqueue(raw: string, opts: TtsOptions, rawEnd: number): void {
    const text = cleanSpeech(raw)
    const job: Job = {
      seq: this.nextSeq++,
      raw: raw.trimEnd(),
      text,
      rawEnd,
      opts,
      skip: text === '',
      failed: false,
      done: text === '',
      audio: null,
    }
    this.jobs.set(job.seq, job)
    if (!job.skip) this.fetchQueue.push(job)
  }

  private pump(): void {
    while (this.loading < SYNTH_CONCURRENCY && this.fetchQueue.length > 0) {
      const job = this.fetchQueue.shift()
      if (job === undefined) break
      this.loading++
      void this.load(job)
    }
    this.pumpSchedule()
    this.syncSpeech()
  }

  private async load(job: Job): Promise<void> {
    const myGen = this.generation
    const controller = new AbortController()
    this.controllers.set(job.seq, controller)
    try {
      const key = JSON.stringify(job.opts) + '|' + job.text
      const cached = decodeCache.get(key)
      if (cached) {
        job.audio = cached
      } else {
        const result = await this.synthesizeWithRetry(job, controller.signal, myGen)
        if (result === null) return
        job.audio = result.audio
        if (result.cacheable) {
          if (decodeCache.size >= CACHE_MAX) {
            const oldest = decodeCache.keys().next().value
            if (oldest !== undefined) decodeCache.delete(oldest)
          }
          decodeCache.set(key, result.audio)
        }
      }
    } catch (e) {
      if (this.generation !== myGen || controller.signal.aborted) return
      job.failed = true
      log.warn({ err: e instanceof Error ? e.message : String(e) }, 'segment synthesis failed')
      bus.emit('ui:toast', {
        text: `语音合成失败: ${e instanceof Error ? e.message : String(e)}`,
        durationMs: TOAST_DURATION_ERROR_MS,
      })
      // Hold the segment's place silently rather than letting later audio
      // jump ahead of it.
      job.audio = this.silence(job.raw.length)
    } finally {
      this.controllers.delete(job.seq)
      if (this.generation === myGen) {
        job.done = true
        this.loading = Math.max(0, this.loading - 1)
        this.pump()
      }
    }
  }

  private async synthesizeWithRetry(
    job: Job,
    signal: AbortSignal,
    myGen: number,
  ): Promise<{ audio: AudioBuffer; cacheable: boolean } | null> {
    let lastError: unknown
    for (let attempt = 0; attempt < SYNTH_ATTEMPTS; attempt++) {
      if (this.generation !== myGen || signal.aborted) return null
      try {
        return await this.synthesizeOnce(job, signal, myGen)
      } catch (e) {
        if (this.generation !== myGen) return null
        lastError = e
        if (attempt < SYNTH_ATTEMPTS - 1) {
          const message = e instanceof Error ? e.message : String(e)
          log.warn({ err: message, attempt: attempt + 1 }, 'segment synthesis failed, retrying')
          await new Promise<void>((resolve) => {
            setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1))
          })
        }
      }
    }
    throw lastError
  }

  private async synthesizeOnce(
    job: Job,
    signal: AbortSignal,
    myGen: number,
  ): Promise<{ audio: AudioBuffer; cacheable: boolean } | null> {
    const stream = await tts(job.text, job.opts, signal)
    if (this.generation !== myGen) return null
    if (stream.pcm) {
      const { rate, channels: rawChannels } = stream.pcm
      const channels = Math.max(1, rawChannels)
      const chunks: Uint8Array[] = []
      let total = 0
      const reader = stream.body.getReader()
      for (;;) {
        const { value, done } = await reader.read()
        if (this.generation !== myGen) {
          void reader.cancel().catch(() => undefined)
          return null
        }
        if (done) break
        chunks.push(value)
        total += value.length
      }
      const bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
      }
      const frame = 2 * channels
      const frames = Math.floor(bytes.length / frame)
      if (frames === 0) throw new Error('empty speech audio')
      return { audio: this.pcmToBuffer(bytes, frames, rate, channels), cacheable: false }
    }
    const bytes = await readTTSStream(stream)
    if (this.generation !== myGen) return null
    const audio = await getCtx().decodeAudioData(bytes)
    if (audio.length === 0) throw new Error('empty speech audio')
    return { audio, cacheable: true }
  }

  private pcmToBuffer(bytes: Uint8Array, frames: number, rate: number, channels: number): AudioBuffer {
    const buffer = getCtx().createBuffer(channels, frames, rate)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let c = 0; c < channels; c++) {
      const channel = buffer.getChannelData(c)
      for (let i = 0; i < frames; i++) {
        channel[i] = view.getInt16((i * channels + c) * 2, true) / INT16_RANGE
      }
    }
    return buffer
  }

  private silence(chars: number): AudioBuffer {
    const ctx = getCtx()
    const seconds = Math.max(0.25, Math.min(8, chars / SILENCE_CHARS_PER_SECOND))
    const frames = Math.max(1, Math.round(ctx.sampleRate * seconds))
    return ctx.createBuffer(1, frames, ctx.sampleRate)
  }

  private pumpSchedule(): void {
    for (;;) {
      const job = this.jobs.get(this.headSeq)
      if (job === undefined) return
      if (job.skip) {
        const ctx = getCtx()
        const mark = Math.max(this.endAt, ctx.currentTime)
        this.timeline.push({ start: mark, end: mark, raw: job.raw, rawEnd: job.rawEnd })
        this.endAt = mark
        this.jobs.delete(job.seq)
        this.headSeq++
        continue
      }
      if (!job.done) return
      if (job.audio !== null) this.scheduleBuffer(job, job.audio)
      this.jobs.delete(job.seq)
      this.headSeq++
    }
  }

  private scheduleBuffer(job: Job, buffer: AudioBuffer): void {
    const ctx = getCtx()
    if (ctx.state !== 'running') void ctx.resume().catch(() => undefined)
    if (masterGain) {
      const volume = job.opts.volume
      masterGain.gain.value = volume === undefined ? 1 : Math.max(0, Math.min(1, volume))
    }
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(masterGain ?? ctx.destination)
    const start = Math.max(this.endAt, ctx.currentTime + LEAD_SECONDS)
    source.start(start)
    const end = start + buffer.duration
    this.endAt = end
    this.timeline.push({ start, end, raw: job.raw, rawEnd: job.rawEnd })
    this.sources.add(source)
    source.addEventListener('ended', () => {
      this.sources.delete(source)
      this.syncSpeech()
    }, { once: true })
    if (!job.failed) this.startLip()
    this.syncSpeech()
  }

  private syncSpeech(): void {
    if (this.speechTimer !== undefined) clearTimeout(this.speechTimer)
    this.speechTimer = undefined
    const ctx = audioCtx
    const now = ctx ? ctx.currentTime : 0
    let reveal = this.revealTo
    let current: string | null = null
    let nextAt = Number.POSITIVE_INFINITY
    const future: ScheduledAudio[] = []
    for (const entry of this.timeline) {
      if (entry.end <= now) {
        reveal = Math.max(reveal, entry.rawEnd)
        continue
      }
      future.push(entry)
      if (entry.start <= now) {
        reveal = Math.max(reveal, entry.rawEnd)
        current = entry.raw
        nextAt = Math.min(nextAt, entry.end)
      } else {
        nextAt = Math.min(nextAt, entry.start)
      }
    }
    this.timeline = future
    const changed = reveal !== this.revealTo || current !== this.current
    this.revealTo = reveal
    this.current = current
    if (changed) this.publishSpeech()
    if (nextAt !== Number.POSITIVE_INFINITY && ctx) {
      this.speechTimer = setTimeout(() => { this.syncSpeech() }, Math.max(0, (nextAt - now) * 1000) + 10)
    }
    const idle = this.jobs.size === 0 && this.timeline.length === 0 && this.tail.trim() === ''
    if (idle) {
      this.stopLip()
      const waiters = this.idleWaiters
      this.idleWaiters = []
      for (const resolve of waiters) resolve()
    }
  }

  private startLip(): void {
    if (this.lipActive) return
    this.lipActive = true
    this.lip?.onStart?.()
    const ctx = audioCtx
    const analyser = analyserNode
    if (!ctx || !analyser) return
    const data = new Uint8Array(analyser.fftSize)
    const loop = (): void => {
      if (!this.lipActive) return
      analyser.getByteTimeDomainData(data)
      let sum = 0
      for (const value of data) {
        const x = (value - 128) / 128
        sum += x * x
      }
      const rms = Math.sqrt(sum / data.length)
      this.lip?.setMouthOpen(Math.min(1, rms * LIP_GAIN))
      this.lipRaf = requestAnimationFrame(loop)
    }
    loop()
  }

  private stopLip(): void {
    if (!this.lipActive) return
    this.lipActive = false
    cancelAnimationFrame(this.lipRaf)
    this.lip?.setMouthOpen(0)
    this.lip?.onEnd?.()
  }
}

export const ttsQueue = new TTSQueue()

export function clearTtsCache(): void {
  decodeCache.clear()
}
