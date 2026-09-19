/** Media helpers shared by the adapters and the delivery wrapper — outbound
 *  media extraction from reply text, and inbound attachment → prompt text
 *  degradation for platforms whose media never enters the conversation. */
import { readFile } from 'node:fs/promises'
import type { InboundAttachment } from './types.js'

/** Image extensions delivered as raster media; other file extensions ride
 *  document upload where the platform supports it. */
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i
const FILE_EXT = /\.(png|jpe?g|gif|webp|bmp|pdf|txt|md|csv|json|ya?ml|zip|xlsx?|docx?|pptx?|log)$/i
const IMAGE_URL = /^https?:\/\/\S+$/i
/** Upper bound for one media byte payload (platform API comfort). */
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024

/** One media item extracted from reply text. */
export interface OutboundMedia {
  /** Absolute http(s) URL or local filesystem path. */
  source: string
  isImage: boolean
}

/** Extract media references from reply text: markdown image syntax first,
 *  then bare image/file URLs and local paths left in the remaining prose. */
export function extractOutboundMedia(text: string): { media: OutboundMedia[]; remainder: string } {
  const media: OutboundMedia[] = []
  let rest = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, _alt: string, src: string) => {
    media.push({ source: src, isImage: IMAGE_EXT.test(src) || IMAGE_URL.test(src) })
    return ''
  })
  rest = rest.replace(/(^|[\s(`])(\S+)/g, (whole, lead: string, token: string) => {
    const bare = token.replace(/^[<"']|[>)"',.]+$/g, '')
    if (!FILE_EXT.test(bare) || !/^(https?:\/\/|[A-Za-z]:[\\/]|\/|~\/)/.test(bare)) return whole
    if (media.some(m => m.source === bare)) return whole
    media.push({ source: bare, isImage: IMAGE_EXT.test(bare) })
    return lead
  })
  return { media, remainder: rest }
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
