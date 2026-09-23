/** MPEG audio frame → the two fields WebCodecs' AudioDecoder must be
 *  configured with before it can decode anything. `AudioDecoderConfig`
 *  requires `codec`, `sampleRate` and `numberOfChannels`, and only the
 *  bitstream knows the rate — so it is read out of the first frame header
 *  rather than assumed. */

/** What an `AudioDecoder` is configured with (the codec is the caller's). */
export interface Mp3Format {
  sampleRate: number
  channels: number
}

/** MPEG-1 rates, indexed by the header's sampling-rate bits; MPEG-2 halves
 *  them and MPEG-2.5 quarters them (index 3 is reserved). */
const SAMPLE_RATES = [44100, 48000, 32000]

/** Read the format of the MPEG frame at the start of *first*. Undefined for
 *  anything that is not a frame header — another container, a truncated
 *  buffer — so the caller can take its whole-buffer path instead. */
export function parseMp3Format(first: Uint8Array): Mp3Format | undefined {
  if (first.length < 4) return undefined
  const h = ((first[0] << 24) | (first[1] << 16) | (first[2] << 8) | first[3]) >>> 0
  if (h >>> 21 !== 0x7ff) return undefined // the 11-bit sync word
  const version = (h >>> 19) & 0b11
  if (version === 1) return undefined // reserved
  const rateIdx = (h >>> 10) & 0b11
  if (rateIdx === 3) return undefined // reserved
  return {
    sampleRate: SAMPLE_RATES[rateIdx] / (version === 3 ? 1 : version === 2 ? 2 : 4),
    channels: ((h >>> 6) & 0b11) === 3 ? 1 : 2,
  }
}
