// AudioWorklet — runs on the audio thread. The owning AudioContext is created
// at 16 kHz (Vosk's expected rate), so input arrives already at the right
// sample rate; this processor only takes channel 0 (mono) and converts
// Float32 [-1,1] → 16-bit PCM, posting each 128-frame quantum to the main
// thread as a transferable ArrayBuffer (zero-copy across the thread boundary).
// Loaded via `audioContext.audioWorklet.addModule(new URL('./pcm-worklet.ts', import.meta.url))`.

// The TS DOM lib doesn't ship the AudioWorklet-global types (registerProcessor
// / AudioWorkletProcessor base), so declare the minimal surface we use.
interface AudioWorkletProcessorImpl {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean | void;
}
declare const AudioWorkletProcessor: {
  prototype: AudioWorkletProcessorImpl;
  new (): AudioWorkletProcessorImpl;
};
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessorImpl): void;

class PcmRecorder extends AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const channel = input && input[0];
    if (!channel || channel.length === 0) return true;
    const pcm = new Int16Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      let s = channel[i];
      if (s < -1) s = -1;
      else if (s > 1) s = 1;
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
    return true;
  }
}

registerProcessor('pcm-recorder', PcmRecorder);

export {};
