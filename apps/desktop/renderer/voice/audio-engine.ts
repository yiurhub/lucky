// Mic capture engine — module-level singleton behind the push-to-talk hotkey.
//
// The first press used to pay for AudioContext creation + AudioWorklet module
// compile inside the keydown gesture (hundreds of ms stall). The engine moves
// that weight to an idle warm-up after mount: `warmVoiceAudio()` pre-creates
// the 16 kHz context and loads the worklet module once; a press only runs
// getUserMedia + graph connect + resume. `stopCapture()` suspends the context
// (releasing the audio render thread) but keeps the compiled module warm for
// reuse; `closeVoiceAudio()` does the full teardown for app unmount.
//
// An AnalyserNode taps the same source that feeds the recognizer and powers
// the listening pulse bars via `readVoiceLevels`.

// `?worker&url` is the only suffix that compiles the TS and emits it as a
// standalone chunk: the plain `new URL(..., import.meta.url)` form treats it
// as an opaque asset, so the build inlined the raw TS as a `data:` URL that
// both `script-src 'self'` refuses and the audio thread cannot parse.
import pcmWorkletUrl from './pcm-worklet.ts?worker&url';

/** Bar count of the listening spectrum pulse (rendered by the chat input). */
export const VOICE_PULSE_BARS = 5;

let ctx: AudioContext | null = null;
// Single shared creation promise — a press racing the idle warm-up (or a
// double warm-up) must not build two contexts.
let ctxReady: Promise<AudioContext> | null = null;

function ensureContext(): Promise<AudioContext> {
  if (ctx && ctx.state !== 'closed') return Promise.resolve(ctx);
  ctxReady ??= (async () => {
    const c = new AudioContext({ sampleRate: 16_000 });
    try {
      await c.audioWorklet.addModule(pcmWorkletUrl);
    } catch (e) {
      void c.close().catch(() => {
        /* noop */
      });
      ctxReady = null; // allow a later press / warm-up to retry
      throw e;
    }
    ctx = c;
    return c;
  })();
  return ctxReady;
}

/** Idle warm-up of the audio pipeline. Called once on app mount; safe to
 *  call repeatedly. A best-effort resume covers the case where the user
 *  already interacted with the window (sticky activation) — otherwise the
 *  press-time resume in `startCapture` runs inside the keydown gesture. */
export function warmVoiceAudio(): void {
  const go = (): void => {
    void ensureContext()
      .then((c) => c.resume())
      .catch(() => {
        /* gesture-gated autoplay or device busy — press-time resume retries */
      });
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(go);
  else setTimeout(go, 150);
}

interface Capture {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  node: AudioWorkletNode;
  sink: GainNode;
}

let capture: Capture | null = null;

/** Open the mic + build the capture graph. `onPcm` receives each 128-frame
 *  16-bit PCM quantum. getUserMedia stays the first await so the OS mic
 *  prompt remains bound to the keydown gesture. */
export async function startCapture(onPcm: (buf: ArrayBuffer) => void): Promise<void> {
  if (capture) stopCapture();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, sampleRate: 16_000, echoCancellation: true, noiseSuppression: true },
  });
  try {
    const c = await ensureContext();
    // The hotkey keydown is the user gesture — lift a warm-up-time autoplay
    // suspension here. No-op when the context is already running.
    await c.resume().catch(() => {
      /* keep going: policy-permitted contexts are already running */
    });
    const source = c.createMediaStreamSource(stream);
    // Analyser tap powers the pulse bars; the worklet path feeds the recognizer.
    const analyser = c.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.6;
    const node = new AudioWorkletNode(c, 'pcm-recorder');
    // Silent gain keeps the worklet in the render graph (a capture-only
    // branch with no path to destination may be pruned).
    const sink = c.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(c.destination);
    source.connect(analyser);
    node.port.onmessage = (e: MessageEvent): void => {
      const buf = e.data;
      if (buf instanceof ArrayBuffer) onPcm(buf);
    };
    resetLevels();
    capture = { stream, source, analyser, node, sink };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}

/** Tear down the live capture: stop the mic, cut the graph, suspend the
 *  context. Suspending releases the audio render thread while the compiled
 *  worklet module stays warm for the next press. */
export function stopCapture(): void {
  const c = capture;
  capture = null;
  if (!c) return;
  c.node.port.onmessage = null;
  for (const n of [c.node, c.source, c.analyser, c.sink]) {
    try {
      n.disconnect();
    } catch {
      /* already gone */
    }
  }
  c.stream.getTracks().forEach((t) => t.stop());
  if (ctx && ctx.state === 'running') {
    void ctx.suspend().catch(() => {
      /* noop */
    });
  }
}

/** Full teardown for app unmount — closes the context (the warm module
 *  dies with it; the next mount's warm-up rebuilds). */
export function closeVoiceAudio(): void {
  stopCapture();
  const c = ctx;
  ctx = null;
  ctxReady = null;
  if (c && c.state !== 'closed') {
    void c.close().catch(() => {
      /* already closed */
    });
  }
}

// ── Spectrum pulse meter ────────────────────────────────────────
// fftSize 256 @ 16 kHz → 128 bins of 62.5 Hz. Five log-spaced centres
// cover the voice band (≈140 Hz … 2.8 kHz).
const spectrum = new Uint8Array(128);
const PULSE_BINS = [2, 6, 11, 22, 45];
const levels = new Float32Array(VOICE_PULSE_BARS);

function resetLevels(): void {
  levels.fill(0);
}

/** Fill `out` with per-bar levels (0..1) from the live analyser — voice-band
 *  bins with fast-attack / slow-release smoothing so bars jump on speech and
 *  fall gracefully in pauses. False when no capture is live, so the caller's
 *  rAF loop stops itself instead of idling. */
export function readVoiceLevels(out: Float32Array): boolean {
  const c = capture;
  if (!c) return false;
  c.analyser.getByteFrequencyData(spectrum);
  const n = Math.min(out.length, VOICE_PULSE_BARS);
  for (let i = 0; i < n; i++) {
    const bin = PULSE_BINS[i];
    // ±1 bin max — a single bin flickers with harmonics.
    const raw = Math.max(spectrum[bin - 1] ?? 0, spectrum[bin], spectrum[bin + 1] ?? 0) / 255;
    // Perceptual curve: keeps quiet speech visible over the noise floor.
    const target = Math.max(0.08, Math.pow(raw, 1.35));
    const cur = levels[i];
    levels[i] = cur + (target - cur) * (target > cur ? 0.5 : 0.12);
    out[i] = levels[i];
  }
  return true;
}
