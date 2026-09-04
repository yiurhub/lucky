/** dsh session log → lucky read models.
 *
 *  The dsh log is the conversation's source of truth; this module folds it
 *  back into the two shapes lucky's readers serve: the renderer-facing
 *  SessionMessage list and the LangChain BaseMessage context the loop
 *  hydrates from. Two folds over upstream's own projection rules — the
 *  current surface (`ctx.sessionQuery.readSurface`, post-replacement model
 *  view) and the append-origin transcript (raw log, human-visible history).
 *  A session with no dsh records reads as `null` so every caller keeps its
 *  legacy checkpoint path. */
import { SessionId, isAppendSurfaceEvent, type SessionEvent, type SurfaceEvent } from '@deepseek-ai/dsh-session';
import {
  createMessage,
  type AssistantMessage,
  type CallId,
  type ContentBlock,
  type TokenUsage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm';
import type { SessionQueryEngine, SessionSurfaceSnapshot } from '@deepseek-ai/dsh-session-query';
import { HumanMessage, AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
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

/** Short memo for the persisted-revision lookup — listSnapshots walks the
 *  whole store per call, and stats polls repeat it for unchanged sessions. */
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
    if (live) return (live as unknown as { events: unknown[] }).events.length;
    const memo = versionMemo.get(sid);
    if (memo && memo.until > Date.now()) return memo.value;
    if (!isDshHostReady()) return null;
    const ctx = await getDshContext();
    const ps = (
      ctx as {
        sessionPersistence?: { listSnapshots?: () => Promise<Array<{ header: { id: string }; revision: unknown }>> };
      }
    ).sessionPersistence;
    if (!ps?.listSnapshots) return null;
    const hit = (await ps.listSnapshots()).find((s) => s.header.id === sid);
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

/** Current surface → the LangChain context the loop hydrates from. Mirrors
 *  upstream's `deriveMessages`: user prompts, assistant blocks (text /
 *  reasoning / tool-call), and tool results back in model-history order. */
export async function dshContextMessages(sid: string): Promise<BaseMessage[] | null> {
  const snap = await loadDshSurface(sid);
  if (!snap) return null;
  const out: BaseMessage[] = [];
  for (const ev of snap.events) {
    switch (ev.type) {
      case 'user/message': {
        const m = ev.data; // the event data IS the message on this surface type
        const content = textOfBlocks(m.content);
        if (!content) break;
        out.push(new HumanMessage({ content, id: m.id, additional_kwargs: { createdAt: ev.time } }));
        break;
      }
      case 'assistant/message': {
        const m = ev.data.message;
        if (m.content.length === 0) break; // usage-host node — never model context
        const text = textOfBlocks(m.content);
        const reasoning = reasoningOfBlocks(m.content);
        const content: Array<{ type: string; [k: string]: unknown }> = [];
        if (reasoning) content.push({ type: 'thinking', thinking: reasoning, text: reasoning });
        if (text) content.push({ type: 'text', text });
        const toolCalls = m.content
          .filter((b): b is Extract<ContentBlock, { type: 'tool-call' }> => b.type === 'tool-call')
          .map((b) => {
            let args: Record<string, unknown> = {};
            try {
              const parsed = b.arguments ? JSON.parse(b.arguments) : {};
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                args = parsed as Record<string, unknown>;
              }
            } catch {
              /* non-JSON model args hydrate as an empty call */
            }
            return { id: b.id as string, name: b.name, args };
          });
        out.push(
          new AIMessage({
            content,
            id: m.id,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            additional_kwargs: { createdAt: ev.time },
          })
        );
        break;
      }
      case 'tool/result': {
        const m = ev.data.message;
        const block = m.content[0];
        const content = block?.type === 'tool-result' ? textOfBlocks(block.content) : '';
        out.push(
          new ToolMessage({
            content,
            tool_call_id: m.source?.callId,
            id: m.id,
            additional_kwargs: { createdAt: ev.time },
          })
        );
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Legacy checkpoint → dsh seed events (one balanced synthetic turn).
 *
 *  Migration seam for twin creation: a session whose history predates the dsh
 *  log gets its checkpoint messages replayed as the twin's seed, so the log
 *  holds the WHOLE conversation and the loop hydrates one coherent context.
 *  Events carry contiguous seqs from 0 — `prepare(id, { seed })` appends the
 *  `session/end-seed` marker itself. Empty checkpoint → empty array. */
export async function legacySeedEvents(sid: string): Promise<SessionEvent[]> {
  const { readLatestCheckpoint } = await import('@/agents/checkpoint/index.js');
  const { rebuildMessage } = await import('@/agents/graph/types.js');
  const { inflateMessages } = await import('@/services/session/blobs.js');
  const r = readLatestCheckpoint(sid);
  const raw = (r?.checkpoint?.channel_values ?? {})['messages'];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  let msgs: BaseMessage[];
  try {
    msgs = (await inflateMessages(sid, raw)).map(rebuildMessage).filter(Boolean) as BaseMessage[];
  } catch {
    return [];
  }
  const events: SessionEvent[] = [];
  let seq = 0;
  const push = (type: string, data: unknown, surface?: { surfaceOp: 'append' }) => {
    events.push({ type, seq: seq++, time: Date.now(), data, ...(surface ?? {}) } as unknown as SessionEvent);
  };
  push('turn/start', { turn: 1 });
  push('step/start', { turn: 1, step: 1 });
  for (const m of msgs) {
    const type = (m as unknown as { getType(): string }).getType();
    const content = typeof m.content === 'string' ? m.content : '';
    if (type === 'human') {
      if (!content) continue;
      push(
        'user/message',
        createMessage({
          role: 'user',
          content: [{ type: 'text', text: content }],
          source: { kind: 'user' },
        }) as UserMessage,
        { surfaceOp: 'append' }
      );
    } else if (type === 'ai') {
      const blocks: ContentBlock[] = [];
      const parts = Array.isArray(m.content)
        ? (m.content as Array<{ type?: string; text?: string; thinking?: string }>)
        : [];
      const reasoning = parts
        .filter((p) => p.type === 'thinking')
        .map((p) => p.thinking ?? p.text ?? '')
        .join('');
      const text =
        parts
          .filter((p) => p.type === 'text')
          .map((p) => p.text ?? '')
          .join('') || (typeof m.content === 'string' ? m.content : '');
      if (reasoning) blocks.push({ type: 'reasoning', text: reasoning });
      if (text) blocks.push({ type: 'text', text });
      for (const tc of (m as unknown as { tool_calls?: Array<{ id?: string; name?: string; args?: unknown }> })
        .tool_calls ?? []) {
        if (!tc.id || !tc.name) continue;
        blocks.push({
          type: 'tool-call',
          id: tc.id as CallId,
          name: tc.name,
          arguments: JSON.stringify(tc.args ?? {}),
        });
      }
      if (blocks.length === 0) continue;
      const um = (
        m as unknown as {
          usage_metadata?: {
            input_tokens?: number;
            output_tokens?: number;
            input_token_details?: { cache_read?: number; cache_creation?: number };
          };
        }
      ).usage_metadata;
      const usage: TokenUsage | undefined = um
        ? {
            inputTokens: Math.max(
              0,
              (um.input_tokens ?? 0) -
                (um.input_token_details?.cache_read ?? 0) -
                (um.input_token_details?.cache_creation ?? 0)
            ),
            outputTokens: um.output_tokens ?? 0,
            ...(um.input_token_details?.cache_read ? { cacheReadTokens: um.input_token_details.cache_read } : {}),
            ...(um.input_token_details?.cache_creation
              ? { cacheWriteTokens: um.input_token_details.cache_creation }
              : {}),
          }
        : undefined;
      push(
        'assistant/message',
        {
          turn: 1,
          step: 1,
          message: createMessage({
            role: 'assistant',
            content: blocks,
            source: { kind: 'model', provider: 'lucky', model: 'legacy' },
          }) as AssistantMessage,
          ...(usage ? { usage } : {}),
        },
        { surfaceOp: 'append' }
      );
    } else if (type === 'tool') {
      const toolCallId = (m as unknown as { tool_call_id?: string }).tool_call_id;
      if (!toolCallId) continue;
      push(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: createMessage({
            role: 'user',
            content: [
              { type: 'tool-result', toolCallId: toolCallId as CallId, content: [{ type: 'text', text: content }] },
            ],
            source: { kind: 'tool', callId: toolCallId as CallId },
          }),
        },
        { surfaceOp: 'append' }
      );
    }
  }
  push('step/end', { turn: 1, step: 1 });
  push('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return events;
}
