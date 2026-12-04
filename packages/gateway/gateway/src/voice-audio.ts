/**
 * Voice-channel audio: a synthesized clip as the one shape libopus encodes for
 * Discord — 48 kHz stereo s16le. Hermes leaves both the decode and the resample
 * to FFmpeg (`FFmpegPCMAudio`, adapter.py:3688), and this plugin already spawns
 * it for the voice-bubble transcode, so this is that same call with this path's
 * arguments rather than a decoder of its own. Null when ffmpeg is missing or
 * the bytes are not audio it can read — the caller then delivers the reply
 * another way instead of losing it.
 */
import { ffmpegBytes } from './media.js'

/** The rate every voice packet carries. The channel count is in the args
 *  below; both live here so a caller sizing a clip does not restate them. */
export const PCM_RATE = 48_000

export async function decodeToPcm(bytes: Buffer): Promise<Buffer | null> {
  return ffmpegBytes(bytes, '.mp3', ['-ar', String(PCM_RATE), '-ac', '2', '-f', 's16le'], '.pcm')
}
