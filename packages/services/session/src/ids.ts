/** Canonical message id / role derivation (the archive key the renderer's
 *  edit / delete / regenerate paths address messages by). Moved here from the
 *  removed legacy checkpoint store — the derivation is pure and still defines
 *  the id contract for normalized session messages. */
import { createHash } from 'crypto';

/** Strip message content shapes (string | array | array of blocks) to plain
 *  text — the id hash and search indexing read the same text. */
export function extractMessageContent(m: any): string {
  const c = m?.kwargs?.content ?? m?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p: any) => {
        if (typeof p === 'string') return p;
        if (p?.type === 'text') return p.text ?? '';
        return '';
      })
      .join('');
  }
  return '';
}

/** Canonical short role names. Serialised {lc:1} dicts carry the class name
 *  ("HumanMessage" → "humanmessage"), mapped back to the short form. */
const ROLE_ALIAS: Record<string, string> = {
  humanmessage: 'human',
  aimessage: 'ai',
  toolmessage: 'tool',
  systemmessage: 'system',
};

export function messageRole(m: any): string {
  const rawRole = String(Array.isArray(m?.id) ? m.id[m.id.length - 1] : (m?.type ?? 'unknown')).toLowerCase();
  return ROLE_ALIAS[rawRole] ?? rawRole;
}

/** Resolve a stable id for a message: explicit id, else `tool:<tcid>` for tool
 *  rows, else `auto:<createdAt>:<content-hash>`. The synthetic id deliberately
 *  excludes `role` — role normalisation must never change an id. */
export function archiveIdOf(m: any, role: string): string | undefined {
  const explicit = m?.kwargs?.id ?? m?.id;
  if (typeof explicit === 'string' && explicit) return explicit;
  if (role === 'tool') {
    const tcid = m?.kwargs?.tool_call_id ?? m?.tool_call_id;
    if (typeof tcid === 'string' && tcid) return `tool:${tcid}`;
  }
  const createdAt = m?.kwargs?.additional_kwargs?.createdAt ?? m?.additional_kwargs?.createdAt ?? 0;
  const content = extractMessageContent(m) ?? '';
  if (!createdAt && !content) return undefined;
  return `auto:${createdAt}:${createHash('sha1').update(content).digest('hex').slice(0, 16)}`;
}

/** The message's canonical id (role-aware). */
export function messageArchiveId(m: any): string | undefined {
  return archiveIdOf(m, messageRole(m));
}
