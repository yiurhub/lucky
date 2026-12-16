import createLogger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { loadConfig } from '@lucky/settings/store.js'
import { decodeToPcm } from './decoders.js'

const log = createLogger('tts')

/** The PCM every streaming engine answers in: raw int16 little-endian mono at
 *  24 kHz, the shape hermes' own streamers yield (`tools/tts_streaming.py`).
 *  The rate and the channel count are what the response header declares. */
export const PCM_RATE = 24000
export const PCM_CHANNELS = 1

/** What one streaming engine resolves to: `pcm` when the provider already
 *  answers PCM, `transcode` when its answer is a compressed container the
 *  selected decoder turns into PCM, plus the format those bytes end up in. */
export interface PcmConfig {
  mode: 'pcm' | 'transcode'
  rate: number
  channels: number
}

/** How one engine's audio is delivered — `defaults.tts.engineStreams`, beside
 *  the voice and the preset the same engine already keeps there: `edge` has no
 *  model row to hang a delivery choice on any more than it has one for its
 *  voice, and a provider engine's row is the provider's data, not the
 *  operator's. The built-in edge engine streams PCM by default (its MP3 answer
 *  is decoded on the server) so playback starts as audio is synthesized; a
 *  configured row always wins and clearing the row restores this default. An
 *  engine naming no mode streams nothing. */
const DEFAULT_STREAMS: Readonly<Record<string, PcmConfig>> = {
  edge: { mode: 'transcode', rate: PCM_RATE, channels: PCM_CHANNELS },
}

export function engineStream(engineId: string): PcmConfig | undefined {
  const row = loadConfig().defaults.tts.engineStreams?.[engineId]
  if (!row) return DEFAULT_STREAMS[engineId]
  return {
    mode: row.mode,
    rate: count(row.rate) ?? PCM_RATE,
    channels: count(row.channels) ?? PCM_CHANNELS,
  }
}

/** The content type an engine's PCM answers with. The rate and the channel
 *  count ride the header so the client's player opens at the format it is
 *  about to receive instead of guessing. */
export function pcmContentType(config: PcmConfig): string {
  return `audio/pcm; rate=${config.rate}; channels=${config.channels}`
}

/** Turn an engine's own byte stream into PCM. `pcm` is already the format, so
 *  it passes straight through; `transcode` goes through whichever decoder the
 *  config selects (`./decoders.js`). Undefined when that decoder cannot run —
 *  the caller serves the engine's own bytes, and the log is the only record of
 *  why. Nothing reads the source before the decoder answers, so the fallback
 *  leaves the engine's stream whole. */
export function pcmStream(
  source: ReadableStream<Uint8Array>,
  config: PcmConfig,
): ReadableStream<Uint8Array> | undefined {
  if (config.mode === 'pcm') return source
  try {
    return decodeToPcm(source, { rate: config.rate, channels: config.channels })
  } catch (e) {
    log.warn(`tts stream transcode unavailable: ${errorMessage(e)}`)
    return undefined
  }
}

/** A positive whole count — samples per second, channels. Anything else is a
 *  row that never passed the schema, and the default stands. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}
