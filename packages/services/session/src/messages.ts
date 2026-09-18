/** Transcript readers. The dsh session log is the conversation's single
 *  source of truth; src/dsh/read.ts folds it into SessionMessage[] and this
 *  module is the cached, route-facing face of those reads. The legacy
 *  checkpoint/archive store these readers used to fall back to is removed
 *  with the checkpoint tree. mtime/version-cached via cache.ts. */
import type { SessionMessage } from './types.js';
import { dshSurfaceMessages, dshTranscriptMessages, dshFirstUserPrompt } from '@lucky/dsh-core/read.js';

/** CC LogOption.firstPrompt parity (utils/log.ts): first genuine user message's
 *  first line, truncated to 50 chars with an ellipsis when longer. Derived on
 *  read — never stored. Shared by the sessions-list route and the agents route
 *  (which derive the same display title from different readers) so the two lists
 *  never drift on the truncation rule. */
export function deriveFirstPrompt(messages: { role: string; kind?: string; content: string }[]): string {
  const first = messages.find((m) => m.role === 'user' && !m.kind && m.content);
  const text = first?.content ?? '';
  const line = text.split('\n')[0]?.slice(0, 50) ?? '';
  return line + (text.length > 50 ? '…' : '') || 'No prompt';
}

/** Read the full conversation (current surface — post-replacement view) for
 *  the given session. Source of truth for SessionDetail view. */
export async function loadFullMessages(sessionId: string): Promise<SessionMessage[]> {
  return (await dshSurfaceMessages(sessionId).catch(() => null)) ?? [];
}

/** Append-origin transcript: every message the user ever saw, usage riding
 *  on the assistant events (compaction-immutable totals). */
export async function loadAllHistoricalMessages(sessionId: string): Promise<SessionMessage[]> {
  return (await dshTranscriptMessages(sessionId).catch(() => null)) ?? [];
}

/** Complete transcript (same reader as the totals view — content is stored
 *  inline, so `inflate` is a no-op on this source). */
export async function loadArchivedMessages(sessionId: string, opts?: { inflate?: boolean }): Promise<SessionMessage[]> {
  void opts;
  return (await dshTranscriptMessages(sessionId).catch(() => null)) ?? [];
}

/** First-line title derived from the first genuine user message (CC
 *  `firstPrompt` parity) — the display title for the agents-list / chat header.
 *  Returns null when there is no user message yet (caller falls back to the
 *  agent name). */
export async function getFirstUserPrompt(sessionId: string): Promise<string | null> {
  return (await dshFirstUserPrompt(sessionId).catch(() => null)) ?? null;
}

/** Shared cursor-page slicing over an ordered message array
 *  (MessageCursorPage semantics): no cursor → the newest `limit`;
 *  `before` → the `limit` rows strictly older than the cursor;
 *  `anchor` → a `limit`-sized window centred on that message.
 *  Cursor/anchor not found → empty page. */
export function sliceMessagePage<T extends { id?: string }>(
  msgs: T[],
  limit: number,
  before?: string,
  anchor?: string
): {
  page: T[];
  hasBefore: boolean;
  hasAfter: boolean;
} {
  if (anchor) {
    const pos = msgs.findIndex((m) => m.id === anchor);
    if (pos === -1) return { page: [], hasBefore: false, hasAfter: false };
    const start = Math.max(0, pos - Math.floor(limit / 2));
    const end = Math.min(msgs.length, start + limit);
    return { page: msgs.slice(start, end), hasBefore: start > 0, hasAfter: end < msgs.length };
  }
  if (before) {
    const pos = msgs.findIndex((m) => m.id === before);
    if (pos === -1) return { page: [], hasBefore: false, hasAfter: false };
    const start = Math.max(0, pos - limit);
    return { page: msgs.slice(start, pos), hasBefore: start > 0, hasAfter: pos < msgs.length - 1 };
  }
  return { page: msgs.slice(-limit), hasBefore: msgs.length > limit, hasAfter: false };
}

/** One cursor-paged window over the current surface (MessageCursorPage
 *  parity). The surface IS the post-compaction base and content is inline,
 *  so only the page is materialized — a bounded request never pays for the
 *  whole transcript. */
export async function loadArchivedMessagePage(
  sessionId: string,
  opts: { limit: number; before?: string; anchorMessageId?: string; compact?: boolean }
): Promise<{
  items: SessionMessage[];
  oldestCursor: string | null;
  newestCursor: string | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}> {
  void opts.compact;
  const dsh = (await dshSurfaceMessages(sessionId).catch(() => null)) ?? [];
  const { page, hasBefore, hasAfter } = sliceMessagePage(dsh, opts.limit, opts.before, opts.anchorMessageId);
  return {
    items: page,
    oldestCursor: page[0]?.id ?? null,
    newestCursor: page[page.length - 1]?.id ?? null,
    hasMoreBefore: hasBefore,
    hasMoreAfter: hasAfter,
  };
}

/** Permanently delete one message. The dsh log is append-only — a surface
 *  replace op (the dsh compaction transaction) is the only way to drop a
 *  message from the derived history; until that lands the edit returns false
 *  and callers surface the degradation. */
export async function deleteSessionMessage(_sessionId: string, _msgId: string): Promise<boolean> {
  void _sessionId;
  void _msgId;
  return false;
}

/** Truncate the conversation at `fromMessageId` (inclusive) — regenerate /
 *  edit-resend. Same append-only constraint as the delete path. */
export async function truncateSessionFromMessage(_sessionId: string, _fromMessageId: string): Promise<boolean> {
  void _sessionId;
  void _fromMessageId;
  return false;
}

/** Replace one message's content in place. Same append-only constraint. */
export async function replaceSessionMessage(
  _sessionId: string,
  _msgId: string,
  _patch: { content: string }
): Promise<boolean> {
  void _sessionId;
  void _msgId;
  void _patch;
  return false;
}
