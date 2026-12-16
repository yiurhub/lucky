/** Media helpers shared by the adapters and the delivery wrapper — outbound
 *  media extraction from reply text, and inbound attachment → prompt text
 *  degradation for platforms whose media never enters the conversation. */
import { execFile } from 'node:child_process'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { ffmpegBinary } from '@lucky/tts/decoders.js'
import type { InboundAttachment } from './types.js'

const run = promisify(execFile)

/** Image extensions delivered as raster media; other file extensions ride
 *  document upload where the platform supports it. */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i
/** Deliverable extensions, as one alternation: the bare-path filter and the
 *  MEDIA tag's end anchor must agree (hermes MEDIA_DELIVERY_EXTS, base.py:1196). */
const FILE_EXT_ALT = 'png|jpe?g|gif|webp|bmp|tiff|svg|mp4|mov|avi|mkv|webm|3gp|mp3|m2a|wav|ogg|opus|m4a|flac'
  + '|pdf|docx?|odt|rtf|txt|md|epub|xlsx?|ods|csv|tsv|json|xml|ya?ml|kmz|kml|geojson|gpx|pptx?|odp|key'
  + '|zip|tar|gz|tgz|bz2|xz|7z|rar|apk|ipa|html?'
const FILE_EXT = new RegExp(`\\.(${FILE_EXT_ALT})$`, 'i')
const IMAGE_URL = /^https?:\/\/\S+$/i
/** Hermes _MEDIA_CJK_TERMINATORS (base.py:1233): a full-width mark ends a MEDIA
 *  path the way the ASCII terminator set does. */
const MEDIA_CJK_TERMINATORS = '（）〈〉《》：，。；！？、“”‘’【】'
/** Hermes MEDIA_TAG_CLEANUP_RE (base.py:1235): `MEDIA:<path>` behind up to three
 *  quote/emphasis markers, the path quoted — backtick, double or single — or
 *  anchored `~/`, `/` or a drive letter, ended by the terminator set above or
 *  the next glued `MEDIA:`. */
const MEDIA_TAG = new RegExp(
  '[`"\'*_]{0,3}MEDIA:\\s*('
  + '`[^`\\n]+?`|"[^"\\n]+?"|\'[^\'\\n]+?\''
  + '|(?:~/|/|[A-Za-z]:[/\\\\])\\S+?(?:[^\\S\\n]+\\S+?)*?\\.(?:' + FILE_EXT_ALT + '))'
  + `(?=[\\s\`"'*_,;:)\\]}\\[${MEDIA_CJK_TERMINATORS}]|MEDIA:|\\.(?:\\s|$)|$)`
  + '[`"\'*_]{0,3}\\.?',
  'gi',
)
/** Upper bound for one media byte payload (platform API comfort). */
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024
/** Hermes base.py:43-48 — the ext sets that partition outbound media into
 *  sender families. */
const AUDIO_EXT = /\.(ogg|opus|mp3|m2a|wav|m4a|flac)$/i
const VIDEO_EXT = /\.(mp4|mov|avi|mkv|webm|3gp)$/i
/** Telegram sendAudio accepts only MP3/M4A; every other platform takes any
 *  audio ext (base.py:186). */
const TELEGRAM_AUDIO_EXT = /\.(mp3|m4a)$/i

/** The sender family one outbound media item routes to. */
export type MediaKind = 'image' | 'voice' | 'video' | 'document'

/** Hermes should_send_media_as_audio: whether an audio file routes to the
 *  platform's voice sender. `isVoice` is the [[audio_as_voice]] marker's
 *  claim — any format, the adapter transcodes. */
export function shouldSendMediaAsAudio(adapterKind: string, source: string, isVoice = false): boolean {
  if (!AUDIO_EXT.test(source)) return false
  return adapterKind !== 'telegram' || isVoice || TELEGRAM_AUDIO_EXT.test(source)
}

/** Partition one outbound source by extension (scheduler_delivery.py:1144):
 *  audio → voice, video → video, raster → image, everything else → document.
 *  `asDocument` ([[as_document]]) forces document routing for audio. */
export function mediaKindOf(adapterKind: string, source: string, isVoice = false, asDocument = false): MediaKind {
  if (!asDocument && shouldSendMediaAsAudio(adapterKind, source, isVoice)) return 'voice'
  if (VIDEO_EXT.test(source)) return 'video'
  if (IMAGE_EXT.test(source) || IMAGE_URL.test(source)) return 'image'
  return 'document'
}

/** One media item extracted from reply text. */
export interface OutboundMedia {
  /** Absolute http(s) URL or local filesystem path. */
  source: string
  isImage: boolean
  /** The reply carried [[audio_as_voice]] — audio of any format routes to the
   *  voice sender (base.py:186). */
  isVoice?: boolean
  /** The reply carried [[as_document]] — audio routes as a document. */
  asDocument?: boolean
}

/** Hermes _normalize_media_tag_path (base.py:1307): drop a wrapping backtick or
 *  quote pair, then leading quotes and trailing sentence punctuation. */
function normalizeMediaTagPath(raw: string): string {
  let path = raw.trim()
  if (/^([`"'])[\s\S]*\1$/.test(path)) path = path.slice(1, -1).trim()
  return path.replace(/^[`"']+/, '').replace(/[`"',.;:)}\]]+$/, '')
}

/** Extract media references from reply text: markdown image syntax first,
 *  then bare image/file URLs and local paths left in the remaining prose.
 *  Routing markers ([[audio_as_voice]], [[as_document]]) never render —
 *  stripped here, their claim attached to the extracted items (base.py:1423). */
export function extractOutboundMedia(text: string): { media: OutboundMedia[]; remainder: string } {
  const isVoice = text.includes('[[audio_as_voice]]')
  const asDocument = text.includes('[[as_document]]')
  const media: OutboundMedia[] = []
  let rest = text.replace(/\[\[(?:audio_as_voice|as_document)\]\]/g, '')
  rest = rest.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, _alt: string, src: string) => {
    media.push({ source: src, isImage: IMAGE_EXT.test(src) || IMAGE_URL.test(src), isVoice, asDocument })
    return ''
  })
  rest = rest.replace(MEDIA_TAG, (whole, path: string) => {
    // base.py:1235 — the tag is a directive, not prose: a deliverable path is
    // consumed, an unknown extension survives for the bare-path pass (#34517).
    const src = normalizeMediaTagPath(path)
    if (!FILE_EXT.test(src)) return whole
    if (!media.some(m => m.source === src)) media.push({ source: src, isImage: IMAGE_EXT.test(src), isVoice, asDocument })
    return ''
  })
  rest = rest.replace(/(^|[\s(`])(\S+)/g, (whole, lead: string, token: string) => {
    const bare = token.replace(/^[<"']|[>)"',.]+$/g, '')
    if (!FILE_EXT.test(bare) || !/^(https?:\/\/|[A-Za-z]:[\\/]|\/|~\/)/.test(bare)) return whole
    if (media.some(m => m.source === bare)) return whole
    media.push({ source: bare, isImage: IMAGE_EXT.test(bare), isVoice, asDocument })
    return lead
  })
  return { media, remainder: rest }
}

/** One ffmpeg conversion over bytes that are not a file: temp file in, temp
 *  file out, both cleaned up. Null when ffmpeg is missing or the run fails —
 *  every caller then keeps what it already had rather than losing the clip.
 *  The binary is the tree's own resolver's (`@lucky/tts/decoders.js`), not PATH
 *  alone: the copy an operator installs from the console is the copy this
 *  finds, and a machine with none degrades the way it always did. */
export async function ffmpegBytes(bytes: Uint8Array, ext: string, args: string[], outExt: string): Promise<Buffer | null> {
  const stem = join(tmpdir(), `lucky_voice_${Date.now()}_${Math.random().toString(36).slice(2)}`)
  const input = `${stem}${ext || '.bin'}`
  const out = `${stem}${outExt}`
  try {
    await writeFile(input, bytes)
    await run(ffmpegBinary() ?? 'ffmpeg', ['-v', 'error', '-y', '-i', input, ...args, out], { timeout: 60_000 })
    return await readFile(out)
  } catch {
    return null
  } finally {
    await Promise.all([unlink(input).catch(() => undefined), unlink(out).catch(() => undefined)])
  }
}

/** Ogg/Opus transcode of in-memory media, for an adapter that needs the
 *  bubble format and holds bytes rather than a path (feishu plays Opus only,
 *  telegram's voice sender accepts it alone). Null when ffmpeg is missing or
 *  the run fails — the caller then sends the original format. */
export async function transcodeBytesToOggOpus(bytes: Uint8Array, ext: string): Promise<Buffer | null> {
  // base.py:64 transcode_to_ogg_opus, voip-tuned for a native voice bubble.
  return ffmpegBytes(bytes, ext, ['-acodec', 'libopus', '-ac', '1', '-b:a', '32k', '-vbr', 'on',
    '-application', 'voip', '-compression_level', '10', '-f', 'ogg'], '.ogg')
}

const MEDIA_FETCH_TIMEOUT_MS = 30_000

/** Fetch a remote media source with a deadline and a hard byte cap; an
 *  oversized body is cancelled as soon as the running total crosses the cap. */
async function fetchMediaBytes(url: string): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(MEDIA_FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`media fetch ${res.status}`)
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) {
    void res.body?.cancel().catch(() => undefined)
    throw new Error('media exceeds size limit')
  }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { value, done } = (await reader.read()) as { value: Uint8Array; done: boolean }
    if (done) break
    total += value.length
    if (total > MAX_MEDIA_BYTES) {
      void reader.cancel().catch(() => undefined)
      throw new Error('media exceeds size limit')
    }
    parts.push(value)
  }
  return Buffer.concat(parts, total)
}

/** Resolve a media source to bytes: a Buffer as-is, a string fetched (an
 *  http(s) URL) or read (a local path, `~` expanded). */
export async function resolveBytes(source: Buffer | string): Promise<Buffer> {
  if (typeof source !== 'string') return source
  if (/^https?:\/\//i.test(source)) return fetchMediaBytes(source)
  return readFile(source.replace(/^~(?=\/|$)/, process.env.USERPROFILE ?? process.env.HOME ?? ''))
}

/** Resolve one extracted item to raw bytes. URLs are fetched, local paths are
 *  read; oversized or unreadable sources return undefined (text stays as-is). */
export async function loadOutboundMedia(item: OutboundMedia): Promise<Buffer | undefined> {
  try {
    const buf = /^https?:\/\//i.test(item.source)
      ? await fetchMediaBytes(item.source)
      : await readFile(item.source.replace(/^~(?=\/|$)/, process.env.USERPROFILE ?? process.env.HOME ?? ''))
    if (!buf.length || buf.length > MAX_MEDIA_BYTES) return undefined
    return buf
  } catch {
    return undefined
  }
}

/** Media the reply text may ride as a caption (hermes `_CAPTIONABLE_EXTS`,
 *  send_message_senders.py:21): raster, video and documents. A voice or audio
 *  note is excluded — a caption on a voice bubble reads as a separate label. */
const CAPTIONABLE_EXT =
  /\.(png|jpe?g|gif|webp|bmp|mp4|mov|avi|mkv|webm|3gp|pdf|docx?|txt|md|csv|xlsx?|zip)$/i
/** Native caption caps in characters (send_message_senders.py:23): Telegram
 *  holds a photo or video caption to 1024, and one conservative ceiling covers
 *  the rest. */
export const TELEGRAM_CAPTION_LIMIT = 1024
export const DEFAULT_CAPTION_LIMIT = 4096

/** Hermes `_media_caption_split` (send_message_senders.py:25): the one place
 *  that decides whether the reply text rides on the media as its caption.
 *  A caption only for exactly one captionable file whose text fits the
 *  platform's cap — with several files, which one the text belongs to is
 *  ambiguous, so it stays a message of its own. */
export function mediaCaptionSplit(
  text: string,
  media: OutboundMedia[],
  maxCaptionLen: number,
): { caption?: string; text: string } {
  const stripped = text.trim()
  if (
    !stripped ||
    media.length !== 1 ||
    stripped.length > maxCaptionLen ||
    media[0]?.isVoice === true ||
    !CAPTIONABLE_EXT.test(media[0]?.source ?? '')
  ) {
    return { text }
  }
  return { caption: stripped, text: '' }
}

/** The media-type extensions the platform's own names leave off, for the leaf
 *  name dsh stores a file under — a reader's tooling decides by extension. */
const MIME_EXT: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/amr': 'amr',
  'audio/silk': 'silk',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
}

/** One attachment's display name: the platform's when it gave one, else the
 *  kind — with the media type's extension filled in when the name carries
 *  none (a platform that names an upload by its opaque key). */
function fileNameOf(a: InboundAttachment): string {
  const name = a.name ?? a.kind
  if (/\.[A-Za-z0-9]{1,5}$/.test(name)) return name
  const mime = a.mediaType?.split(';')[0]?.trim()
  const ext = mime ? MIME_EXT[mime] : undefined
  return ext ? `${name}.${ext}` : name
}

/** Prompt-facing lines for attachments that never entered the conversation:
 *  the platform answered its media download with a key and nothing else, or
 *  handed over a URL instead of bytes. Everything else rides the turn as an
 *  attachment block, so a line here is always a real loss. */
export function describeAttachments(attachments: InboundAttachment[] | undefined): string {
  const lines = (attachments ?? [])
    .filter(a => !a.data)
    .map(a => (a.url ? `[${a.kind}: ${fileNameOf(a)}](${a.url})` : `[${a.kind}: ${fileNameOf(a)} could not be downloaded]`))
  return lines.length ? `\n\n${lines.join('\n')}` : ''
}

/** The bridge's file inputs for one inbound message: every non-image attachment
 *  that arrived with its bytes. dsh commits each verbatim and request assembly
 *  projects it to a handle naming its saved path — the model opens the bytes
 *  with its own tools, and nothing here looks inside one. Undefined when none
 *  qualify. */
export function fileTurnInputs(
  attachments: InboundAttachment[] | undefined,
): Array<{ data: Uint8Array; name: string }> | undefined {
  const files = (attachments ?? []).filter(
    (a): a is InboundAttachment & { data: string } => a.kind !== 'image' && !!a.data,
  )
  if (!files.length) return undefined
  return files.map(a => ({ data: Buffer.from(a.data, 'base64'), name: fileNameOf(a) }))
}

/** The bridge's image inputs for one inbound message: the in-band raster
 *  attachments (the dsh attachment store admits these as native image
 *  blocks). Undefined when none qualify — the turn stays text-only. */
export function imageTurnInputs(
  attachments: InboundAttachment[] | undefined,
): Array<{ data: Uint8Array; mediaType: string; name?: string }> | undefined {
  const images = (attachments ?? []).filter(
    (a): a is InboundAttachment & { data: string } => a.kind === 'image' && !!a.data,
  )
  if (!images.length) return undefined
  return images.map(a => ({
    data: Buffer.from(a.data, 'base64'),
    mediaType: a.mediaType ?? 'image/png',
    name: a.name,
  }))
}

/** The rate QQ and WeChat voice is decoded at — the recognizer's own, and what
 *  hermes' `pilk.silk_to_wav(..., rate=16000)` asks for. */
const SILK_RATE = 16_000

/** Whether bytes carry Skype's SILK, whatever extension the platform gave them:
 *  QQ hands a voice note over as `*.amr` while the payload is SILK v3, and the
 *  marker can sit behind the container's own leading byte (hermes
 *  `_looks_like_silk`, qqbot/adapter.py:2035, misses that variant and leans on
 *  the extension instead). */
function isSilk(bytes: Buffer): boolean {
  return bytes.subarray(0, 10).toString('latin1').includes('#!SILK')
}

/** A 44-byte RIFF/WAVE header around 16-bit mono PCM, the container both the
 *  recognizer and the model's own tools read. */
function wavOf(pcm: Uint8Array, rate: number): Buffer {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

/** SILK to WAV, the step hermes' `_convert_silk_to_wav` (qqbot/adapter.py:2039)
 *  takes through `pilk`: neither ffmpeg nor the recognizer reads Skype's codec,
 *  so a QQ/WeChat voice note never becomes words without it. `silk-wasm` plays
 *  pilk's part here. Anything that is not SILK comes back untouched, so every
 *  voice note can be handed to this. */
export async function silkToWav(bytes: Buffer): Promise<Buffer> {
  if (!isSilk(bytes)) return bytes
  const { decode } = await import('silk-wasm')
  const { data } = await decode(bytes, SILK_RATE)
  return wavOf(data, SILK_RATE)
}
