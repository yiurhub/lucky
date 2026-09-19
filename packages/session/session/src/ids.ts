/** Canonical message id / role derivation (the archive key the renderer's
 *  edit / delete / regenerate paths address messages by). Moved here from the
 *  removed legacy checkpoint store — the derivation is pure and still defines
 *  the id contract for normalized session messages. */
import { createHash } from 'crypto'

/** A serialised message row — every field optional because the derivation reads
 *  a stored dict whose shape the writer, not a type, guarantees. */
interface StoredMessage {
  type?: unknown
  id?: unknown
  content?: unknown
  tool_call_id?: unknown
  additional_kwargs?: { createdAt?: unknown }
  kwargs?: {
    content?: unknown
    id?: unknown
    tool_call_id?: unknown
    additional_kwargs?: { createdAt?: unknown }
  }
}

/** Read a stored message dict, tolerating anything that is not one. */
function asMessage(m: unknown): StoredMessage {
  return m !== null && typeof m === 'object' ? m : {}
}

/** `Array.isArray` narrows `unknown` to `any[]`; this keeps the element type
 *  unknown, so every read of an element stays a checked one. */
function isUnknownArray(v: unknown): v is unknown[] {
  return Array.isArray(v)
}

/** One content block's text — `{type:'text', text}` is the only shape with any. */
function textOfBlock(p: unknown): string {
  if (p === null || typeof p !== 'object') return ''
  const b = p as { type?: unknown; text?: unknown }
  return b.type === 'text' && typeof b.text === 'string' ? b.text : ''
}

/** Strip message content shapes (string | array | array of blocks) to plain
 *  text — the id hash and search indexing read the same text. */
export function extractMessageContent(m: unknown): string {
  const row = asMessage(m)
  const c = row.kwargs?.content ?? row.content
  if (typeof c === 'string') return c
  if (isUnknownArray(c)) return c.map(p => (typeof p === 'string' ? p : textOfBlock(p))).join('')
  return ''
}

/** Canonical short role names. Serialised {lc:1} dicts carry the class name
 *  ("HumanMessage" → "humanmessage"), mapped back to the short form. */
const ROLE_ALIAS: Record<string, string> = {
  humanmessage: 'human',
  aimessage: 'ai',
  toolmessage: 'tool',
  systemmessage: 'system',
}

export function messageRole(m: unknown): string {
  const row = asMessage(m)
  const raw = isUnknownArray(row.id) ? row.id[row.id.length - 1] : row.type
  const rawRole = typeof raw === 'string' ? raw.toLowerCase() : 'unknown'
  return ROLE_ALIAS[rawRole] ?? rawRole
}

/** The row's creation stamp, `0` when absent or unusable — it only ever widens
 *  the auto id. */
function createdAtOf(row: StoredMessage): string | number {
  const raw = row.kwargs?.additional_kwargs?.createdAt ?? row.additional_kwargs?.createdAt
  return typeof raw === 'string' || typeof raw === 'number' ? raw : 0
}

/** Resolve a stable id for a message: explicit id, else `tool:<tcid>` for tool
 *  rows, else `auto:<createdAt>:<content-hash>`. The synthetic id deliberately
 *  excludes `role` — role normalisation must never change an id. */
export function archiveIdOf(m: unknown, role: string): string | undefined {
  const row = asMessage(m)
  const explicit = row.kwargs?.id ?? row.id
  if (typeof explicit === 'string' && explicit) return explicit
  if (role === 'tool') {
    const tcid = row.kwargs?.tool_call_id ?? row.tool_call_id
    if (typeof tcid === 'string' && tcid) return `tool:${tcid}`
  }
  const createdAt = createdAtOf(row)
  const content = extractMessageContent(row)
  if (!createdAt && !content) return undefined
  return `auto:${createdAt}:${createHash('sha1').update(content).digest('hex').slice(0, 16)}`
}

/** The message's canonical id (role-aware). */
export function messageArchiveId(m: unknown): string | undefined {
  return archiveIdOf(m, messageRole(m))
}
