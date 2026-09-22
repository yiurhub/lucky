/** Media helpers shared by the adapters and the delivery wrapper — outbound
 *  media extraction from reply text, and inbound attachment → prompt text
 *  degradation for platforms whose media never enters the conversation. */
import { execFile } from 'node:child_process'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { InboundAttachment } from './types.js'

const run = promisify(execFile)

/** Image extensions delivered as raster media; other file extensions ride
 *  document upload where the platform supports it. */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i
const FILE_EXT = /\.(png|jpe?g|gif|webp|bmp|pdf|txt|md|csv|json|ya?ml|zip|xlsx?|docx?|pptx?|log)$/i
const IMAGE_URL = /^https?:\/\/\S+$/i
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
  rest = rest.replace(/(^|[\s(`])(\S+)/g, (whole, lead: string, token: string) => {
    const bare = token.replace(/^[<"']|[>)"',.]+$/g, '')
    if (!FILE_EXT.test(bare) || !/^(https?:\/\/|[A-Za-z]:[\\/]|\/|~\/)/.test(bare)) return whole
    if (media.some(m => m.source === bare)) return whole
    media.push({ source: bare, isImage: IMAGE_EXT.test(bare), isVoice, asDocument })
    return lead
  })
  return { media, remainder: rest }
}

/** Ogg/Opus transcode of in-memory media, for an adapter that needs the
 *  bubble format and holds bytes rather than a path (feishu plays Opus only,
 *  telegram's voice sender accepts it alone). Null when ffmpeg is missing or
 *  the run fails — the caller then sends the original format. */
export async function transcodeBytesToOggOpus(bytes: Uint8Array, ext: string): Promise<Buffer | null> {
  const stem = join(tmpdir(), `lucky_voice_${Date.now()}_${Math.random().toString(36).slice(2)}`)
  const input = `${stem}${ext || '.bin'}`
  const out = `${stem}.ogg`
  try {
    await writeFile(input, bytes)
    // base.py:64 transcode_to_ogg_opus, voip-tuned for a native voice bubble.
    await run('ffmpeg', ['-v', 'error', '-y', '-i', input,
      '-acodec', 'libopus', '-ac', '1', '-b:a', '32k', '-vbr', 'on',
      '-application', 'voip', '-compression_level', '10', '-f', 'ogg', out], { timeout: 60_000 })
    return await readFile(out)
  } catch {
    return null
  } finally {
    await Promise.all([unlink(input).catch(() => undefined), unlink(out).catch(() => undefined)])
  }
}

/** Resolve a media source to bytes: a Buffer as-is, a string fetched (an
 *  http(s) URL) or read (a local path, `~` expanded). */
export async function resolveBytes(source: Buffer | string): Promise<Buffer> {
  if (typeof source !== 'string') return source
  if (/^https?:\/\//i.test(source)) return Buffer.from(await (await fetch(source)).arrayBuffer())
  return readFile(source.replace(/^~(?=\/|$)/, process.env.USERPROFILE ?? process.env.HOME ?? ''))
}

/** Resolve one extracted item to raw bytes. URLs are fetched, local paths are
 *  read; oversized or unreadable sources return undefined (text stays as-is). */
export async function loadOutboundMedia(item: OutboundMedia): Promise<Buffer | undefined> {
  try {
    const buf = /^https?:\/\//i.test(item.source)
      ? Buffer.from(await (await fetch(item.source)).arrayBuffer())
      : await readFile(item.source.replace(/^~(?=\/|$)/, process.env.USERPROFILE ?? process.env.HOME ?? ''))
    if (!buf.length || buf.length > MAX_MEDIA_BYTES) return undefined
    return buf
  } catch {
    return undefined
  }
}

/** Prompt-facing text for attachments that never entered the conversation as
 *  media (no in-band bytes, or the platform's media is not admitted). Images
 *  with `data` ride the attachment seam and are not described. */
export function describeAttachments(attachments: InboundAttachment[] | undefined): string {
  const lines = (attachments ?? [])
    .filter(a => !(a.kind === 'image' && a.data))
    .map((a) => {
      const label = a.name ?? a.mediaType ?? a.kind
      return a.url
        ? `[${a.kind}: ${label}](${a.url})`
        : `[${a.kind}: ${label}${a.data ? '' : ' — 未接入对话，仅此占位'}]`
    })
  return lines.length ? `\n\n${lines.join('\n')}` : ''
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
