/** dsh session log → lucky read models.
 *
 *  The dsh log is the conversation's source of truth; this module folds it
 *  back into the renderer-facing SessionMessage list, as two folds over
 *  upstream's own projection rules — the current surface
 *  (`ctx.sessionQuery.readSurface`, post-replacement model view) and the
 *  append-origin transcript (raw log, human-visible history).
 *  A session with no dsh records reads as `null` so every caller keeps its
 *  legacy checkpoint path. */
import { SessionId, isAppendSurfaceEvent, type SessionEvent, type SurfaceEvent } from '@deepseek-ai/dsh-session';
import { type ContentBlock, type TokenUsage } from '@deepseek-ai/dsh-llm';
import type { SessionQueryEngine, SessionSurfaceSnapshot } from '@deepseek-ai/dsh-session-query';
import { getDshContext, isDshHostReady } from './host.js';
import type { SessionMessage } from '@/services/session/types.js';
import { estimateTokens } from '@/services/session/types.js';
import logger from '@/utils/logger.js';

const log = logger('dsh-read');

/** Resolve the query engine (the base bundle mounts it; search stays disabled
 *  there while exact reads work). `null` when the host is down. */
async function query(): Promise<SessionQueryEngine | null> {
  if (!isDshHostReady()) return null;
  try {
    const ctx = await getDshContext();
    return (ctx as { sessionQuery?: SessionQueryEngine }).sessionQuery ?? null;
  } catch (e) {
    log.debug({ err: (e as Error)?.message }, 'dsh query engine unavailable');
    return null;
  }
}

/** Current surface events for one session, or `null` when the host is down or
 *  the log holds no records (SESSION_QUERY_SESSION_NOT_FOUND / empty fold). */
export async function loadDshSurface(sid: string): Promise<SessionSurfaceSnapshot | null> {
  const q = await query();
  if (!q) return null;
  try {
    const snap = await q.readSurface(SessionId(sid));
    if (snap.events.length === 0) return null;
    return snap;
  } catch (e) {
    log.debug({ err: (e as Error)?.message, sid }, 'dsh surface read failed');
    return null;
  }
}

/** Full raw log for one session (append-origin transcript source), or `null`
 *  when the host is down / the session has no dsh records. */
export async function loadDshRawLog(sid: string): Promise<SessionEvent[] | null> {
  const q = await query();
  if (!q) return null;
  try {
    const snap = await q.readSession(SessionId(sid));
    if (snap.events.length === 0) return null;
    return snap.events;
  } catch (e) {
    log.debug({ err: (e as Error)?.message, sid }, 'dsh raw log read failed');
    return null;
  }
}

/** Detached header + full raw log for one session — the metadata layer's
 *  single read: header (id/createdAt/cwd), `session/title` events, and the
 *  request/header EpochHeader fold (the session's model binding) all derive
 *  from one observation. `null` when the host is down / the log does not
 *  exist (callers keep their legacy-row path). */
export async function dshSessionLog(
  sid: string
): Promise<{ header: { id: string; createdAt: number; cwd?: string }; events: SessionEvent[] } | null> {
  const q = await query();
  if (!q) return null;
  try {
    const snap = await q.readSession(SessionId(sid));
    return { header: snap.session, events: snap.events };
  } catch (e) {
    log.debug({ err: (e as Error)?.message, sid }, 'dsh session log read failed');
    return null;
  }
}

/** dsh's own blank-session bit for one session — the `sessionListMetadata`
 *  projection dsh's list summary reads: true until the log's first
 *  `turn/start`, then false for good. `null` when the host is down, the
 *  session has no records, or the projection is absent; callers must read that
 *  as "not blank" (dsh's own `metadata?.blank ?? false`) so a missing value
 *  never hides a session. */
export async function dshSessionBlank(sid: string): Promise<boolean | null> {
  const q = await query();
  if (!q) return null;
  let obs: Awaited<ReturnType<SessionQueryEngine['observeSession']>> | undefined;
  try {
    obs = await q.observeSession(SessionId(sid));
    // The projection key rides dsh-api-session-controller's module augmentation
    // (a package this app does not depend on), so read it structurally — a
    // renamed key degrades to `null`, which callers keep visible.
    const values = obs.projections?.values as { sessionListMetadata?: { blank?: boolean } } | undefined;
    return values?.sessionListMetadata?.blank ?? null;
  } catch (e) {
    log.debug({ err: (e as Error)?.message, sid }, 'dsh blank read failed');
    return null;
  } finally {
    obs?.[Symbol.dispose]?.();
  }
}

/** Text of a message's content blocks. */
function textOfBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/** Reasoning text of a message's content blocks. */
function reasoningOfBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'reasoning' }> => b.type === 'reasoning')
    .map((b) => b.text)
    .join('');
}

/** callId → { name, args } from every assistant message's tool-call blocks —
 *  the same index the legacy reader built off AI `tool_calls`, so a tool row
 *  rehydrates its Input on reload. */
function buildCallIndex(events: readonly SurfaceEvent[]): Map<string, { name: string; args?: unknown }> {
  const idx = new Map<string, { name: string; args?: unknown }>();
  for (const ev of events) {
    if (ev.type !== 'assistant/message') continue;
    for (const block of ev.data.message.content) {
      if (block.type !== 'tool-call') continue;
      let args: unknown;
      try {
        args = block.arguments ? JSON.parse(block.arguments) : {};
      } catch {
        args = {};
      }
      idx.set(block.id, { name: block.name, args });
    }
  }
  return idx;
}

/** Disjoint dsh TokenUsage → the legacy SessionMessage usage fields. The wire
 *  counts `inputTokens` as the canonical prompt total (input + cache), so the
 *  cache split folds back in. */
function usageFields(usage: TokenUsage | undefined): Partial<SessionMessage> {
  if (!usage) return {};
  const input = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  const output = usage.outputTokens ?? 0;
  return {
    ...(input + output > 0 ? { usageTokens: input + output } : {}),
    ...(output > 0 ? { outputTokens: output } : {}),
    ...(input > 0 ? { inputTokens: input } : {}),
    ...(usage.cacheReadTokens ? { cacheRead: usage.cacheReadTokens } : {}),
    ...(usage.cacheWriteTokens ? { cacheWrite: usage.cacheWriteTokens } : {}),
    ...(usage.reasoningTokens ? { reasoningTokens: usage.reasoningTokens } : {}),
  };
}

/** One surface event → zero or one renderer row. Empty-content assistant
 *  messages (usage-host nodes) project to nothing, matching upstream's
 *  `deriveEventMessage`. */
function projectSurfaceEvent(
  ev: SurfaceEvent,
  callIndex: Map<string, { name: string; args?: unknown }>
): SessionMessage | null {
  const base = { createdAt: ev.time, tokenCount: 0 };
  switch (ev.type) {
    case 'user/message': {
      // Upstream surface shape: the event data IS the message (no wrapper).
      const m = ev.data;
      const content = textOfBlocks(m.content);
      if (!content) return null;
      return { ...base, id: m.id, role: 'user', content, tokenCount: estimateTokens(content) };
    }
    case 'assistant/message': {
      const m = ev.data.message;
      const content = textOfBlocks(m.content);
      const reasoning = reasoningOfBlocks(m.content);
      if (!content && !reasoning) return null;
      const model = m.source?.model;
      return {
        ...base,
        id: m.id,
        role: 'assistant',
        content,
        tokenCount: estimateTokens(content),
        ...(reasoning ? { reasoning } : {}),
        ...usageFields(ev.data.usage),
        ...(model ? { modelName: model } : {}),
      };
    }
    case 'tool/result': {
      const m = ev.data.message;
      const callId = m.source?.callId;
      const entry = callIndex.get(callId);
      const block = m.content[0];
      const content = block?.type === 'tool-result' ? textOfBlocks(block.content) : '';
      return {
        ...base,
        id: m.id,
        role: 'tool',
        content,
        toolName: entry?.name,
        toolArgs: entry?.args,
        tokenCount: estimateTokens(content),
      };
    }
    default:
      return null;
  }
}

/** Fold surface events into renderer rows (one pass: index then project). */
function foldMessages(events: readonly SurfaceEvent[]): SessionMessage[] {
  const callIndex = buildCallIndex(events);
  const out: SessionMessage[] = [];
  for (const ev of events) {
    const row = projectSurfaceEvent(ev, callIndex);
    if (row) out.push(row);
  }
  return out;
}

/** Per-session one-slot caches keyed by the log position they were folded at —
 *  a poll re-uses the previous fold until a new event lands. */
const surfaceCache = new Map<string, { key: number; value: SessionMessage[] }>();
const transcriptCache = new Map<string, { key: number; value: SessionMessage[] }>();

function cachedFold(
  cache: Map<string, { key: number; value: SessionMessage[] }>,
  sid: string,
  key: number,
  fold: () => SessionMessage[]
): SessionMessage[] {
  const hit = cache.get(sid);
  if (hit && hit.key === key) return hit.value;
  const value = fold();
  cache.set(sid, { key, value });
  return value;
}

/** Drop a session's folded reads (delete/reset). */
export function invalidateDshReads(sid: string): void {
  surfaceCache.delete(sid);
  transcriptCache.delete(sid);
}

/** Short memo for the persisted-revision lookup — list walks the whole store
 *  per call, and stats polls repeat it for unchanged sessions. */
const versionMemo = new Map<string, { until: number; value: number | string | null }>();
const VERSION_MEMO_MS = 1000;

/** A cheap change signal for one session's dsh log — the live twin's event
 *  count, else the persisted artifact's revision. `null` when the host is
 *  down or the session has no records; callers fold it into mtime cache keys
 *  that would otherwise never bust for dsh-owned transcripts. */
export async function dshLogVersion(sid: string): Promise<number | string | null> {
  try {
    const { getDshSession } = await import('./loop.js');
    const live = getDshSession(sid);
    if (live) return live.snapshotEvents().length;
    const memo = versionMemo.get(sid);
    if (memo && memo.until > Date.now()) return memo.value;
    if (!isDshHostReady()) return null;
    const ctx = await getDshContext();
    const hit = (await ctx.sessionPersistence.list()).find((s) => s.header.id === sid);
    const value = hit ? String(hit.revision) : null;
    versionMemo.set(sid, { until: Date.now() + VERSION_MEMO_MS, value });
    return value;
  } catch {
    return null;
  }
}

/** Current model surface → renderer rows. `null` keeps the caller on its
 *  legacy reader (host down / no dsh records). */
export async function dshSurfaceMessages(sid: string): Promise<SessionMessage[] | null> {
  const snap = await loadDshSurface(sid);
  if (!snap) return null;
  const key = snap.capturedThroughSeq ?? -1;
  return cachedFold(surfaceCache, sid, key, () => foldMessages(snap.events));
}

/** Append-origin transcript (every message the user ever saw, replacement
 *  originals included) → renderer rows. */
export async function dshTranscriptMessages(sid: string): Promise<SessionMessage[] | null> {
  const events = await loadDshRawLog(sid);
  if (!events) return null;
  const key = events.length;
  return cachedFold(transcriptCache, sid, key, () => {
    const surface: SurfaceEvent[] = events.filter(isAppendSurfaceEvent) as SurfaceEvent[];
    return foldMessages(surface);
  });
}

/** First genuine user prompt from the dsh log (CC firstPrompt source), or
 *  `null` when the log has none / no records. */
export async function dshFirstUserPrompt(sid: string): Promise<string | null> {
  const msgs = await dshTranscriptMessages(sid);
  const first = msgs?.find((m) => m.role === 'user' && m.content);
  if (!first) return null;
  const text = first.content;
  const line = text.split('\n')[0]?.slice(0, 50) ?? '';
  return line + (text.length > 50 ? '…' : '') || null;
}
