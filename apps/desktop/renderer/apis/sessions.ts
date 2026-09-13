// Sessions API — history transcript, token stats, session list, and
// per-message delete. All thin REST wrappers over /api/v1/sessions.
import type { TrajectoryKind } from '@shared/types';
import { getApiBaseUrl } from './base';

/** Recovered file/image attachment on a historic message — same shape as the
 *  renderer's AgentAttachment so mapHistoryMessages can pass it straight
 *  through to the existing thumbnail render. */
export interface SessionHistoryAttachment {
  id: string;
  name: string;
  kind: 'image' | 'file';
  dataUrl: string;
  size: number;
}

/** One row from GET /api/v1/sessions/:id/history — the archived LangGraph
 *  transcript (survives compaction). `content` is always a string; tool /
 *  usage fields are optional. Used by the agents panel to rehydrate a
 *  thread after a renderer reload. */
export interface SessionHistoryMessage {
  /** Archive message_id; absent only for rows the archive never stores.
   *  mapHistoryMessages falls back to a local `hist-${i}` key. */
  id?: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  /** Tool name + args on a `tool` (result) row — resolved by the backend from
   *  the preceding assistant `tool_calls`, so a historic tool call rehydrates
   *  its card (Input args + Output result) the same way the live stream does. */
  toolName?: string;
  toolArgs?: unknown;
  /** Anthropic chain-of-thought blocks recovered from the archived assistant
   *  message. Mirrors what the live stream's `type: "thinking"` chunks looked
   *  like during the turn — the agent-panel renderer turns this into a
   *  ThinkingBlock on reload, so historic reasoning surfaces the same way the
   *  live turn did. */
  reasoning?: string;
  /** Inflated image/media attachments (only on turns that carried them). */
  attachments?: SessionHistoryAttachment[];
  /** Unix ms; the backend falls back to checkpoint-read time when the
   *  BaseMessage carries none. Used as the bubble timestamp so historic
   *  turns show their real time instead of blank. */
  createdAt?: number;
  /** Synthetic row kind — `agent_notification` is a background-agent writeback
   *  stored as a HumanMessage; the panel renders it as an injected agent reply
   *  instead of a user turn. */
  kind?: 'agent_notification' | 'compaction_summary';
}

/** Fetch a session's full archived transcript. Best-effort — the caller
 *  maps roles into its own message model and tolerates a fetch failure. */
export async function getSessionHistory(sessionId: string): Promise<SessionHistoryMessage[]> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/history`);
  if (!res.ok) throw new Error(`session history ${res.status}`);
  const body = (await res.json()) as { messages?: SessionHistoryMessage[] };
  return body.messages ?? [];
}

/** One cursor-paged transcript window (`MessageCursorPage` parity).
 *  `before` = the oldest loaded message id → the page strictly before it;
 *  `anchorMessageId` → a window centred on that message; `contentMode: 'compact'`
 *  skips attachment inflation (the anchor-rail metadata fetch). */
export interface SessionMessagePage {
  items: SessionHistoryMessage[];
  oldest_cursor: string | null;
  newest_cursor: string | null;
  has_more_before: boolean;
  has_more_after: boolean;
}
export async function getSessionMessages(
  sessionId: string,
  opts?: { limit?: number; before?: string; anchorMessageId?: string; contentMode?: 'compact' | 'full' }
): Promise<SessionMessagePage> {
  const base = await getApiBaseUrl();
  const qs = new URLSearchParams();
  if (opts?.limit !== undefined) qs.set('limit', String(opts.limit));
  if (opts?.before) qs.set('before', opts.before);
  if (opts?.anchorMessageId) qs.set('anchor_message_id', opts.anchorMessageId);
  if (opts?.contentMode) qs.set('content_mode', opts.contentMode);
  const q = qs.toString();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages${q ? `?${q}` : ''}`);
  if (!res.ok) throw new Error(`session messages ${res.status}`);
  const body = (await res.json()) as SessionMessagePage;
  return {
    items: body.items ?? [],
    oldest_cursor: body.oldest_cursor ?? null,
    newest_cursor: body.newest_cursor ?? null,
    has_more_before: body.has_more_before === true,
    has_more_after: body.has_more_after === true,
  };
}

/** Per-session token accounting from GET /api/v1/sessions/:id/stats.
 *  `currentTokens` is the most recent assistant's input_tokens (the live
 *  context size at rest); `usage` is that over `contextWindow` (0..1).
 *  `tokensByRole`/`cacheRead`/`cacheWrite` sum across every billed turn. */
export interface SessionStats {
  id: string;
  modelId: string;
  /** Stored reasoning-effort choice — "auto" (model default) or one of the
   *  dsh effort ids. The general panel's effort slider reads this. */
  effort: string;
  /** dsh per-model reasoning metadata for the bound model — the effort
   *  slider's stop list (null when the model resolves no metadata). */
  reasoning?: {
    efforts: Array<{ id: string; name: string; description?: string }>;
    defaultEffort?: string;
  } | null;
  contextWindow: number;
  maxTokens: number;
  currentTokens: number;
  usage: number;
  byRole: { user: number; assistant: number; tool: number; system: number };
  /** Record counts per dsh trajectory kind (`TrajectoryKind`). */
  byKind: Record<TrajectoryKind, number>;
  tokensByRole: { input: number; output: number };
  cacheRead: number;
  cacheWrite: number;
  /** Internal reasoning tokens summed across the session (historical only). */
  reasoningTokens?: number;
  /** Estimated session cost in USD (historical only; undefined when the model
   *  has no cost table). */
  cost?: number;
}

/** Fetch a session's token stats. Used by the agents panel header badge;
 *  refreshed after each turn so the context-window meter stays current. */
export async function getSessionStats(sessionId: string): Promise<SessionStats> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/stats`);
  if (!res.ok) throw new Error(`session stats ${res.status}`);
  return (await res.json()) as SessionStats;
}

/** One row from GET /api/v1/sessions (list). Only the fields the agents
 *  panel's create-agent session selector needs — `stats` is carried on the
 *  endpoint but left untyped here to keep the selector light. */
export interface SessionListItem {
  id: string;
  model: string;
  createdAt: number;
  updatedAt?: number;
  active: boolean;
  /** CC LogOption.firstPrompt parity: first user message text, first line
   *  truncated to 50 chars. Derived server-side from the archive on list,
   *  never stored on the session. */
  firstPrompt?: string;
  /** Display title — always the derived firstPrompt when no explicit title
   *  exists (the session schema stores none). List UI shows `title ?? firstPrompt`. */
  title?: string;
  /** Conversation-side fields (session.json) — the sider groups/pins/workspace
   *  bindings read these (conversation properties parity). */
  pinned?: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
  type?: 'acp' | 'lucky';
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string } | null;
  group?: string | null;
  cwd?: string | null;
  /** Set while a turn is in flight (session.json inFlightTurn) — the sider's
   *  running indicator. */
  inFlightTurn?: { startedAt: number; reason?: string } | null;
  /** Bound persona (character) resolved server-side. */
  boundPersona?: { id: string; name: string } | null;
  /** dsh's `sessionListMetadata.blank` projection: the log holds no
   *  `turn/start`, so the session is only a container. Read as false when the
   *  server could not resolve it, so a missing bit never hides a row. */
  blank?: boolean;
}

/** dsh's own session-list visibility rule — `sessionVisible` in its workspace
 *  browser: a session that never started a turn is listed only while it is the
 *  current one. Every session picker filters through here, so a dsh "new
 *  session" row (or any other blank session) cannot surface as a conversation.
 *  Archived sessions are already gone — the server drops them against dsh's
 *  workspace-registry archive set before the payload is built. */
export function visibleSessions<T extends { id: string; blank?: boolean }>(
  rows: readonly T[],
  current: string | null | undefined
): T[] {
  return rows.filter((s) => !s.blank || s.id === current);
}

/** List existing sessions — used by the create-agent modal's "bind to an
 *  existing session" selector. Best-effort; a failed fetch returns []. */
export async function listSessions(): Promise<SessionListItem[]> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions`);
  if (!res.ok) throw new Error(`sessions list ${res.status}`);
  const body = (await res.json()) as { object?: string; data?: SessionListItem[]; sessions?: SessionListItem[] };
  // Hermes api_server.py:3278 pagination shape: {object:"list", data:[...]}.
  // Fallback to legacy `body.sessions` for an older server.
  return body.data ?? body.sessions ?? [];
}

/** Set the per-session model. Takes effect on the next invoke. Empty modelId
 *  clears the override so the session falls back to config primary. */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/model`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId }),
  });
  return res.ok;
}

/** Set the per-session reasoning effort — a dsh effort id from the bound
 *  model's reasoning metadata, or "auto" to clear the override so the model
 *  default applies. Takes effect on the next invoke. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/effort`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ effort }),
  });
  return res.ok;
}

/** Permanently delete one message from a session — backend drops it from the
 *  live checkpoint context (RemoveMessage) and the permanent archive, so the
 *  next /history load and a later turn both drop it. The message id is the
 *  archive's message_id (LangChain id), which /history already returns. */
export async function deleteSessionMessage(sessionId: string, msgId: string): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(
    `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`delete message ${res.status}: ${text || res.statusText}`);
  }
}

/** Truncate a session at `fromMessageId` (inclusive): that message and
 *  everything after it is dropped from the live checkpoint + archive + FTS.
 *  Regenerate / edit-resend call this against the user message, then re-send
 *  the (edited) text as a fresh turn so the backend never accumulates a
 *  duplicate user message or a stale assistant reply. Returns false when the
 *  id isn't in the live checkpoint (cold / already-compacted). */
export async function truncateSession(sessionId: string, fromMessageId: string): Promise<boolean> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/truncate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fromMessageId }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`truncate ${res.status}: ${text || res.statusText}`);
  }
  const body = (await res.json()) as { ok?: boolean };
  return body.ok === true;
}

/** Replace one message's content in place (no rerun) - the edit "Save" path.
 *  Following messages are NOT truncated; the text is overwritten in checkpoint
 *  + archive + FTS so /history reflects the edit on reload. */
export async function replaceSessionMessage(sessionId: string, msgId: string, content: string): Promise<boolean> {
  const base = await getApiBaseUrl();
  const res = await fetch(
    `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`replace message ${res.status}: ${text || res.statusText}`);
  }
  const body = (await res.json()) as { ok?: boolean };
  return body.ok === true;
}

/** Ask the dsh web UI to open one session — the navigating half of a row
 *  click. Best-effort by contract: a backend whose dsh host is still booting,
 *  or a build without the bridge plugin, answers false and the caller keeps
 *  its plain window-open behaviour. */
export async function openSessionInDsh(sessionId: string): Promise<boolean> {
  const base = await getApiBaseUrl();
  try {
    const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/dsh-open`, { method: 'POST' });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}
