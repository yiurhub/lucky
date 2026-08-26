/** Codec + path helpers for the per-thread checkpoint SQLite file.
 *  Compression is an internal storage detail; the column name and its
 *  LangGraph semantics are unchanged. Legacy rows written as plain JSON
 *  text still decode (Buffer inflated, string parsed as-is) — no migration. */
import { deflateSync, inflateSync } from 'node:zlib';
import { join } from 'path';
import { getLuckyDir } from '@/config/index.js';

export const SESSIONS_DIR = join(getLuckyDir(), 'sessions');
export function dbPath(threadId: string): string {
  return join(SESSIONS_DIR, threadId, 'checkpoints.db');
}

export function encodeCheckpoint(obj: unknown): Buffer {
  return deflateSync(Buffer.from(JSON.stringify(obj), 'utf8'), { level: 9 });
}

export function decodeCheckpoint(v: unknown): any {
  if (v == null) return undefined;
  return JSON.parse(Buffer.isBuffer(v) ? inflateSync(v).toString('utf8') : String(v));
}

/** Strip LangChain content shapes (string | array | array of blocks) to
 *  plain text for FTS indexing. Inlined here to avoid a cycle with
 *  sessions.ts (sessions → checkpoint → sessions). */
export function extractMessageContentForFts(m: any): string {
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
