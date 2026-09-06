// Minimal ambient types for sherpa-onnx-node — the package ships only JS, no
// .d.ts. Only the recognizer surfaces stt.ts actually uses are declared
// (OfflineRecognizer for Whisper batch + OnlineRecognizer for streaming
// Zipformer); the rest is intentionally untyped.
declare module 'sherpa-onnx-node' {
  export interface OfflineWhisperConfig {
    encoder: string;
    decoder: string;
    /** Whisper language hint; '' = auto-detect (multilingual). */
    language: string;
    task: 'transcribe' | 'translate';
    tailPaddings: number;
  }
  export interface OfflineRecognizerConfig {
    modelConfig: {
      whisper: OfflineWhisperConfig;
      tokens: string;
      numThreads: number;
      provider: string;
      debug: boolean;
    };
  }
  export interface OfflineStream {
    acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void;
  }
  export class OfflineRecognizer {
    constructor(config: OfflineRecognizerConfig);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): { text?: string };
  }

  // ── Streaming (OnlineRecognizer, Zipformer zh+en) ──────────────────
  // Config passes straight to the native addon — the native code expects
  // `transducer` (not `zipformer2Online`) for Zipformer streaming models.
  export interface TransducerModelConfig {
    encoder: string;
    decoder: string;
    joiner: string;
  }
  export interface OnlineModelConfig {
    transducer?: TransducerModelConfig;
    tokens: string;
    numThreads?: number;
    provider?: string;
    debug?: boolean;
  }
  export interface OnlineRecognizerConfig {
    featureConfig?: { sampleRate: number; featureDim: number };
    modelConfig: OnlineModelConfig;
    enableEndpoint?: boolean;
    rule1MinTrailingSilence?: number;
    rule2MinTrailingSilence?: number;
    rule3MinUtteranceLength?: number;
    numThreads?: number;
    provider?: string;
    debug?: boolean;
  }
  export interface OnlineStream {
    acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void;
    /** Signal no more audio will arrive — flushes the final decode. */
    inputFinished(): void;
  }
  export class OnlineRecognizer {
    constructor(config: OnlineRecognizerConfig);
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    /** True when the decoder detects an utterance boundary (trailing silence). */
    isEndpoint(stream: OnlineStream): boolean;
    /** Clear decoder state at a boundary so the next segment transcribes fresh. */
    reset(stream: OnlineStream): void;
    getResult(stream: OnlineStream): { text?: string };
  }
}
