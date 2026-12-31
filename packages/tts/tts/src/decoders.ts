import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { createReadStream, createWriteStream, existsSync } from 'fs'
import { copyFile, mkdir, mkdtemp, rename, rm } from 'fs/promises'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { delimiter, dirname, join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { createGunzip } from 'zlib'
import { MPEGDecoder } from 'mpg123-decoder'
import { errorMessage } from '@lucky/util-core/errors.js'
import createLogger from '@lucky/util-core/logger.js'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig } from '@lucky/settings/store.js'

const log = createLogger('tts')

/** Which decoder turns a compressed engine answer into PCM. `wasm` is the
 *  bundled pure-WASM MPEG decoder and the default, so a streaming engine works
 *  without the user installing anything; `ffmpeg` is the option that becomes
 *  selectable only once this service has installed a binary for it. */
export type DecoderId = 'wasm' | 'ffmpeg'

export interface DecoderStatus {
  id: DecoderId
  available: boolean
  detail?: string
}

/** The decoder the config names. `defaults.tts.decoder` is optional in the
 *  schema, so it is read defensively and anything but `ffmpeg` is the default. */
export function selectedDecoder(): DecoderId {
  const chosen = (loadConfig().defaults.tts as { decoder?: unknown }).decoder
  return chosen === 'ffmpeg' ? 'ffmpeg' : 'wasm'
}

/** Where the installer lands ffmpeg.exe. */
function installedFfmpeg(): string {
  return join(getLuckyDir(), 'bin', 'ffmpeg.exe')
}

/** ffmpeg to decode with: `LUCKY_FFMPEG` first, then the copy this service
 *  installed, then the `ffmpeg-static` package when the tree carries one, then
 *  `ffmpeg` on PATH. Undefined when the machine has none. Exported because it
 *  is the tree's ONE answer to "where is ffmpeg" — the gateway's voice transcode
 *  runs the same binary, so a copy the operator installed from the console is
 *  the copy every path finds. */
export function ffmpegBinary(): string | undefined {
  const pinned = process.env.LUCKY_FFMPEG
  if (pinned && existsSync(pinned)) return pinned
  const installed = installedFfmpeg()
  if (existsSync(installed)) return installed
  return bundledFfmpeg() ?? onPath('ffmpeg')
}

/** Both decoders with what this machine can run. A decoder the config selected
 *  but the machine cannot run is reported here rather than quietly swapped —
 *  `decodeToPcm` fails on it, and the route refuses to select it. */
export function decoderStatus(): DecoderStatus[] {
  const ffmpeg = ffmpegBinary()
  return [
    { id: 'wasm', available: true, detail: 'mpg123 (WASM, 内置)' },
    { id: 'ffmpeg', available: ffmpeg !== undefined, detail: ffmpeg ?? '未安装 —— 装上才可选择' },
  ]
}

/** Compressed audio → PCM at exactly `opts.rate`/`opts.channels`, interleaved
 *  s16le, chunk by chunk as the engine's bytes arrive. The declared format is a
 *  promise the response headers already made, so a decoder whose own format
 *  differs resamples and mixes onto it. Throws when the selected decoder is not
 *  available — before anything is yielded, so no header is answered in a format
 *  nothing will fill. */
export function decodeToPcm(
  input: ReadableStream<Uint8Array>,
  opts: { rate: number; channels: number },
): ReadableStream<Uint8Array> {
  if (selectedDecoder() === 'ffmpeg') {
    const binary = ffmpegBinary()
    if (!binary) throw new Error('TTS 解码器 ffmpeg 未安装 —— 装上它，或把解码器换回 wasm')
    return ffmpegStream(input, binary, opts)
  }
  return wasmStream(input, opts)
}

// ── wasm (mpg123) ───────────────────────────────────────────────────────

/** MPEG bytes in, PCM out as they decode: the decoder is fed every chunk the
 *  engine answers with, so nothing waits for the synthesis to finish. */
function wasmStream(
  source: ReadableStream<Uint8Array>,
  out: { rate: number; channels: number },
): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  let complained = false
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const decoder = new MPEGDecoder()
      try {
        await decoder.ready
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const { channelData, samplesDecoded, sampleRate, errors } = decoder.decode(value)
          // A frame mpg123 cannot read leaves a gap in the audio, not a failed
          // turn: the first one is worth a line, the rest are noise.
          if (errors.length && !complained) {
            complained = true
            log.warn(`mp3 decode: ${errors[0].message}`)
          }
          if (samplesDecoded) controller.enqueue(pcm16(channelData, samplesDecoded, sampleRate, out))
        }
        controller.close()
      } catch (e) {
        try {
          controller.error(e)
        } catch {
          /* consumer gone */
        }
      } finally {
        decoder.free()
      }
    },
    cancel: () => {
      void reader.cancel().catch(() => {
        /* the engine's own stream may already be done */
      })
    },
  })
}

/** One decoded block → the s16le bytes the header promised. A block whose rate
 *  differs is resampled onto `out.rate` linearly between the two neighbouring
 *  samples; a block whose channel count differs is mixed onto `out.channels` —
 *  down to mono it averages the source's channels, anything else wraps. */
export function pcm16(
  channelData: Float32Array[],
  samples: number,
  sampleRate: number,
  out: { rate: number; channels: number },
): Uint8Array {
  const source = channelData.length
  const count = sampleRate === out.rate ? samples : Math.floor((samples * out.rate) / sampleRate)
  const bytes = new Uint8Array(count * out.channels * 2)
  const view = new DataView(bytes.buffer)
  const step = sampleRate / out.rate
  for (let i = 0; i < count; i++) {
    const position = i * step
    const low = Math.floor(position)
    const high = Math.min(low + 1, samples - 1)
    const frac = position - low
    const at = (channel: number): number => {
      const data = channelData[channel % source]
      return data[low] + (data[high] - data[low]) * frac
    }
    for (let channel = 0; channel < out.channels; channel++) {
      let value: number
      if (out.channels === 1 && source > 1) {
        value = 0
        for (let c = 0; c < source; c++) value += at(c)
        value /= source
      } else {
        value = at(channel)
      }
      view.setInt16((i * out.channels + channel) * 2, clamp16(value), true)
    }
  }
  return bytes
}

/** A float sample onto the s16le range, saturating rather than wrapping. */
function clamp16(value: number): number {
  const clamped = Math.max(-1, Math.min(1, value))
  return Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff)
}

// ── ffmpeg ──────────────────────────────────────────────────────────────

/** The engine's container through ffmpeg, told the output format so it is
 *  exactly what the header promised. The child dies with either end of the
 *  pipe — a consumer that walks away and a source that fails both leave a
 *  process writing into nothing. */
function ffmpegStream(
  source: ReadableStream<Uint8Array>,
  binary: string,
  out: { rate: number; channels: number },
): ReadableStream<Uint8Array> {
  // `-v error` keeps ffmpeg's banner off the pipe; the trailing format args
  // describe the OUTPUT.
  const args = [
    '-v', 'error', '-i', 'pipe:0',
    '-f', 's16le', '-ac', String(out.channels), '-ar', String(out.rate), 'pipe:1',
  ]
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const kill = (): void => {
    child.kill()
  }
  let complaint = ''
  child.stderr.on('data', (chunk: Buffer) => {
    complaint = (complaint + String(chunk)).slice(-2000)
  })
  const input = Readable.fromWeb(source as never)
  input.on('error', kill)
  child.stdin.on('error', kill)
  input.pipe(child.stdin)
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      child.stdout.on('data', (chunk: Buffer) => {
        try {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        } catch {
          /* consumer gone */
        }
      })
      child.stdout.on('end', () => {
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
      child.on('error', (e) => {
        log.warn(`ffmpeg decode failed to start: ${errorMessage(e)}`)
        try {
          controller.error(e)
        } catch {
          /* already closed */
        }
      })
      // ffmpeg's own complaint is the only diagnosis a container it cannot
      // decode leaves behind — the response headers are long gone by then.
      child.on('close', (code) => {
        if (code) log.warn(`ffmpeg decode failed (exit ${code}): ${complaint.trim()}`)
      })
    },
    cancel: () => {
      kill()
      void source.cancel().catch(() => {
        /* the engine's own stream may already be done */
      })
    },
  })
}

/** `ffmpeg-static`'s export is the binary's path. It is an optional dependency
 *  the tree usually does not carry, so the require is guarded rather than
 *  declared — a miss is the normal case, not an error. */
function bundledFfmpeg(): string | undefined {
  try {
    const mod = createRequire(import.meta.url)('ffmpeg-static') as string | { default?: unknown }
    const path = typeof mod === 'string' ? mod : mod.default
    return typeof path === 'string' && existsSync(path) ? path : undefined
  } catch {
    return undefined
  }
}

/** First `name.exe` / `name` on PATH — Windows probes the `.exe` spelling. */
function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const file of [`${name}.exe`, name]) {
      const candidate = join(dir, file)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

// ── install ─────────────────────────────────────────────────────────────

/** The pinned build: ffmpeg-static's win-x64 release binary, an 82 MB static
 *  build with no DLLs to find. Its sha256 below is the whole guard — the file
 *  is versioned, so a download that hashes differently is a wrong or damaged
 *  one and never reaches `~/.lucky/bin`. The URL is the registry mirror this
 *  tree already installs from: the build's own GitHub release is not reachable
 *  from every network the product ships into. */
const FFMPEG_URL = 'https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/ffmpeg-win32-x64.gz'
const FFMPEG_SHA256 = '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00'

let installing = false

/** Whether an install this process started is still running. */
export function ffmpegInstalling(): boolean {
  return installing
}

/** Install ffmpeg in the background. False when there is nothing to do — a
 *  binary is already resolvable, so the decoder is selectable as it stands.
 *  The download takes minutes, so the caller answers at once (with the
 *  optional `onSettled` callback announced when the download lands or fails)
 *  and the status carries `installing` until then. */
export function installFfmpeg(
  onSettled?: (result: { ok: true } | { ok: false; error: string }) => void,
): boolean {
  if (installing) return true
  if (ffmpegBinary()) return false
  installing = true
  let failure: string | undefined
  void install()
    .catch((e: unknown) => {
      failure = errorMessage(e)
      log.error(`ffmpeg install failed: ${failure}`)
    })
    .finally(() => {
      installing = false
      try {
        if (failure === undefined) onSettled?.({ ok: true })
        else onSettled?.({ ok: false, error: failure })
      } catch {
        /* a listener must not break install completion */
      }
    })
  return true
}

async function install(): Promise<void> {
  const target = installedFfmpeg()
  const dir = await mkdtemp(join(tmpdir(), 'lucky-ffmpeg-'))
  try {
    log.info(`ffmpeg install: downloading ${FFMPEG_URL}`)
    const archive = join(dir, 'ffmpeg.gz')
    await download(FFMPEG_URL, archive)

    log.info('ffmpeg install: unpacking')
    const binary = join(dir, 'ffmpeg.exe')
    await pipeline(createReadStream(archive), createGunzip(), createWriteStream(binary))

    log.info('ffmpeg install: checking the checksum')
    const digest = await sha256File(binary)
    if (digest !== FFMPEG_SHA256) {
      throw new Error(`checksum mismatch — expected ${FFMPEG_SHA256}, the download hashes to ${digest}`)
    }

    // Staged then renamed: a half-copied binary is a path `ffmpegBinary` would
    // report as available and a spawn would then fail on.
    await mkdir(dirname(target), { recursive: true })
    await copyFile(binary, `${target}.part`)
    await rename(`${target}.part`, target)
    log.info(`ffmpeg install: ready at ${target}`)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {
      /* left in the temp dir; the OS clears it */
    })
  }
}

async function download(url: string, file: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!res.ok || !res.body) throw new Error(`${url} answered ${res.status}`)
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file))
}

/** A file's sha256, lowercase hex. */
export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}
