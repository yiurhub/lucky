import { Readable } from 'node:stream'
import type { PcmConfig } from '@lucky/tts/pcm.js'
import { engineStream } from '@lucky/tts/pcm.js'
import type { TTSEngine, TTSEngineSpec, TTSProvider, TTSRequest } from '@lucky/tts'

const EDGE_TIMEOUT_MS = 60_000

/** Edge rate spelling: relative SSML percentage against the default rate. */
function edgeRate(speed: number | undefined): string {
  if (speed === undefined || !Number.isFinite(speed) || speed === 1) return 'default'
  const pct = Math.round((speed - 1) * 100)
  return `${pct >= 0 ? '+' : ''}${pct}%`
}

/** Node's streams own the async-iterator bridging, abort and cancel teardown. */
function asyncAudioToWeb(source: AsyncIterable<unknown>, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const stream = Readable.from(source as AsyncIterable<Uint8Array>, { objectMode: false, signal })
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>
}

class EdgeTTSEngine implements TTSEngine {
  constructor(
    readonly id: string,
    readonly displayName: string,
    readonly pcm?: PcmConfig,
  ) {}

  async synthesize(data: TTSRequest, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const { EdgeTTS } = await import('node-edge-tts')
    const tts = new EdgeTTS({
      voice: data.voice,
      lang: data.voice.split('-').slice(0, 2).join('-') || 'zh-CN',
      outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
      rate: edgeRate(data.speed),
      timeout: EDGE_TIMEOUT_MS,
    })
    return asyncAudioToWeb(tts.streamAudio(data.text), signal)
  }
}

/** Edge's provider channel: one credential-free engine per `edge` descriptor. */
export const edgeTtsProvider: TTSProvider = {
  id: 'edge',
  createEngine(spec: TTSEngineSpec): TTSEngine {
    return new EdgeTTSEngine(spec.id, spec.displayName ?? 'Microsoft Edge TTS', engineStream(spec.id))
  },
}
