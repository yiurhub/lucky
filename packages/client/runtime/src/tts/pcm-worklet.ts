// AudioWorklet — the playback ring, on the audio thread.
//
// Hermes' chunked arm writes int16 straight into a PortAudio OutputStream
// opened at the provider's own rate (tts_tool_speaker.py: `_create_output_stream`
// + `_write_pcm`); the browser's equivalent is this ring. The owning
// AudioContext is opened at the response's declared rate, so one ring frame is
// one output frame and nothing resamples between the wire and the speaker.
// Loaded via `audioContext.audioWorklet.addModule(pcmPlayerUrl)`.
//
// Flow control is a credit: `process` reports the ring's free space whenever it
// rises past the high-water mark, and the reader on the main thread parks until
// one arrives rather than buffering a stalled reader without bound (hermes
// bounds the same backlog at 64 chunks per sentence). The ring holds 30 s of
// its rate; a reader that falls further behind than that loses its OLDEST audio.

// The TS DOM lib doesn't ship the AudioWorklet-global types (registerProcessor
// / AudioWorkletProcessor base / the scope's sampleRate), so declare the
// minimal surface used here.
interface AudioWorkletProcessorImpl {
  readonly port: MessagePort
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean | void
}
declare const AudioWorkletProcessor: {
  prototype: AudioWorkletProcessorImpl
  new (): AudioWorkletProcessorImpl
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessorImpl): void
/** Sample rate of the context that loaded this processor. */
declare const sampleRate: number

type InMessage = { type: 'chunk'; samples: Float32Array } | { type: 'end' } | { type: 'stop' }

/** Ring capacity, in seconds of the declared rate. */
const CAP_SECONDS = 30
/** Free-space watermarks (fractions of the cap): the reader is told it may push
 *  again once free rises past HIGH, and the next credit is only armed below LOW,
 *  so one credit covers a ring's worth of reading instead of one per quantum.
 *  HIGH also bounds how long the reader parks — a parked reader is a pause the
 *  response's stall guard would read as a dead stream — so it stays near a
 *  fifth of the cap, well inside `ttsRequestTimeoutMs`. */
const HIGH = 0.2
const LOW = 0.1

class PcmPlayer extends AudioWorkletProcessor {
  private readonly cap = Math.max(1, Math.round(sampleRate * CAP_SECONDS))
  private readonly ring = new Float32Array(this.cap)
  /** Ring head; the filled span is [read, read + size) wrapped at the cap. */
  private read = 0
  private size = 0
  private ended = false
  private stopped = false
  private creditArmed = true
  private sentDrained = false
  private warnedOverflow = false

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent): void => {
      this.onMessage(e.data as InMessage)
    }
  }

  private onMessage(m: InMessage): void {
    if (m.type === 'chunk') {
      this.write(m.samples)
      return
    }
    if (m.type === 'end') {
      this.ended = true
      return
    }
    // reset() on the main thread: drop what hasn't played and go silent.
    this.stopped = true
    this.size = 0
    this.ended = true
    this.postDrained()
  }

  /** Append to the ring, dropping the oldest frames — a chunk larger than the
   *  whole ring keeps its tail, the same policy at a smaller scale. */
  private write(input: Float32Array): void {
    if (this.stopped) return
    const s = input.length > this.cap ? input.subarray(input.length - this.cap) : input
    const drop = this.size + s.length - this.cap
    if (drop > 0) {
      this.read = (this.read + drop) % this.cap
      this.size -= drop
      this.noteOverflow()
    }
    const at = (this.read + this.size) % this.cap
    const head = Math.min(s.length, this.cap - at)
    this.ring.set(s.subarray(0, head), at)
    this.ring.set(s.subarray(head), 0)
    this.size += s.length
    if ((this.cap - this.size) / this.cap < LOW) this.creditArmed = true
  }

  private noteOverflow(): void {
    if (this.warnedOverflow) return
    this.warnedOverflow = true
    this.port.postMessage({ type: 'overflow' })
  }

  private postDrained(): void {
    if (this.sentDrained) return
    this.sentDrained = true
    this.port.postMessage({ type: 'drained' })
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.stopped) return true
    const out = outputs[0]?.at(0)
    if (!out) return true
    const n = Math.min(out.length, this.size)
    for (let i = 0; i < n; i++) out[i] = this.ring[(this.read + i) % this.cap]
    // Starved: the rest of the quantum is silence, never a throw.
    if (n < out.length) out.fill(0, n)
    this.read = (this.read + n) % this.cap
    this.size -= n
    const free = this.cap - this.size
    if (this.size === 0 && this.ended) {
      this.postDrained()
    } else if (this.creditArmed && free / this.cap >= HIGH) {
      this.creditArmed = false
      this.port.postMessage({ type: 'credit', free })
    }
    return true
  }
}

registerProcessor('pcm-player', PcmPlayer)

export {}
