// Sessions API — history transcript, token stats, session list, and
// per-message delete. All thin REST wrappers over /api/v1/sessions.
import type { LlmModelReasoningInfo } from '@deepseek-ai/dsh-llm'
import type { MessageCursorPage } from '@lucky/contracts/types.js'
import type {
  SessionAttachment,
  SessionListItem,
  SessionMessage,
  SessionStats as BaseSessionStats,
} from '@lucky/session'
import { getApiBaseUrl, invalidateSettingsCache } from './base'
import { shell } from '../host.js'
import { restGet, restWrite } from './rest'

/** One row from GET /api/v1/sessions/:id/history — the backend's own message
 *  and attachment shapes under this module's names. Used by the agents panel
 *  to rehydrate a thread after a renderer reload. */
export type SessionHistoryAttachment = SessionAttachment
export type SessionHistoryMessage = SessionMessage

/** Fetch a session's full archived transcript. Best-effort — the caller
 *  maps roles into its own message model and tolerates a fetch failure. */
export async function getSessionHistory(sessionId: string): Promise<SessionHistoryMessage[]> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/history`)
  if (!res.ok) throw new Error(`session history ${res.status}`)
  const body = (await res.json()) as { messages?: SessionHistoryMessage[] }
  return body.messages ?? []
}

/** One cursor-paged transcript window — the backend's page shape (the same
 *  one the `sessions:messages` IPC carries). `before` = the oldest loaded
 *  message id → the page strictly before it; `anchorMessageId` → a window
 *  centred on that message; `contentMode: 'compact'` skips attachment
 *  inflation (the anchor-rail metadata fetch). */
export type SessionMessagePage = MessageCursorPage
export async function getSessionMessages(
  sessionId: string,
  opts?: { limit?: number; before?: string; anchorMessageId?: string; contentMode?: 'compact' | 'full' },
): Promise<SessionMessagePage> {
  const base = await getApiBaseUrl()
  const qs = new URLSearchParams()
  if (opts?.limit !== undefined) qs.set('limit', String(opts.limit))
  if (opts?.before) qs.set('before', opts.before)
  if (opts?.anchorMessageId) qs.set('anchor_message_id', opts.anchorMessageId)
  if (opts?.contentMode) qs.set('content_mode', opts.contentMode)
  const q = qs.toString()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages${q ? `?${q}` : ''}`)
  if (!res.ok) throw new Error(`session messages ${res.status}`)
  const body = (await res.json()) as SessionMessagePage
  return {
    items: body.items,
    oldest_cursor: body.oldest_cursor ?? null,
    newest_cursor: body.newest_cursor ?? null,
    has_more_before:  body.has_more_before,
    has_more_after:  body.has_more_after,
  }
}

/** Per-session token accounting from GET /api/v1/sessions/:id/stats — the
 *  server's own stats plus the bound model's effort metadata, which the route
 *  attaches from its `sessionReasoning` probe. The general panel's effort
 *  slider reads `reasoning`; everything else is the server's contract. */
export interface SessionStats extends BaseSessionStats {
  reasoning?: LlmModelReasoningInfo | null
}

/** Fetch a session's token stats. Used by the agents panel header badge;
 *  refreshed after each turn so the context-window meter stays current. */
export async function getSessionStats(sessionId: string): Promise<SessionStats> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/stats`)
  if (!res.ok) throw new Error(`session stats ${res.status}`)
  return (await res.json()) as SessionStats
}

/** One row from GET /api/v1/sessions (list) — the server's own row type. */
export type { SessionListItem }

/** dsh's own session-list visibility rule — `sessionVisible` in its workspace
 *  browser: a session that never started a turn is listed only while it is the
 *  current one. Every session picker filters through here, so a dsh "new
 *  session" row (or any other blank session) cannot surface as a conversation.
 *  Archived sessions are already gone — the server drops them against dsh's
 *  workspace-registry archive set before the payload is built. */
export function visibleSessions<T extends { id: string; blank?: boolean }>(
  rows: readonly T[],
  current: string | null | undefined,
): T[] {
  return rows.filter(s => !s.blank || s.id === current)
}

/** List existing sessions — used by the create-agent modal's "bind to an
 *  existing session" selector. Best-effort; a failed fetch returns []. */
export async function listSessions(): Promise<SessionListItem[]> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions`)
  if (!res.ok) throw new Error(`sessions list ${res.status}`)
  const body = (await res.json()) as { object?: string; data?: SessionListItem[]; sessions?: SessionListItem[] }
  // Hermes api_server.py:3278 pagination shape: {object:"list", data:[...]}.
  // Fallback to legacy `body.sessions` for an older server.
  return body.data ?? body.sessions ?? []
}

/** Set the per-session model. Takes effect on the next invoke. Empty modelId
 *  clears the override so the session falls back to config primary. */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/model`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId }),
  })
  return res.ok
}

/** Set the per-session reasoning effort — a dsh effort id from the bound
 *  model's reasoning metadata, or "auto" to clear the override so the model
 *  default applies. Takes effect on the next invoke. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/effort`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ effort }),
  })
  return res.ok
}

/** Delete one message from a session. The dsh log is append-only, so the
 *  backend currently answers `ok: false` — a caller treats false as "not
 *  supported" rather than "not found". The message id is the session log's
 *  message id, which /history already returns. */
export async function deleteSessionMessage(sessionId: string, msgId: string): Promise<void> {
  const base = await getApiBaseUrl()
  const res = await fetch(
    `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'DELETE' },
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`delete message ${res.status}: ${text || res.statusText}`)
  }
}

/** Truncate a session at `fromMessageId` (inclusive) — the regenerate /
 *  edit-resend primitive. Returns false while the backend's append-only log
 *  makes it a no-op; a caller that gets false re-sends the edited text as a
 *  fresh turn once the backend can drop the old one. */
export async function truncateSession(sessionId: string, fromMessageId: string): Promise<boolean> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/truncate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fromMessageId }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`truncate ${res.status}: ${text || res.statusText}`)
  }
  const body = (await res.json()) as { ok?: boolean }
  return body.ok === true
}

/** Replace one message's content in place (no rerun) - the edit "Save" path.
 *  Returns false while the backend's append-only log makes it a no-op. */
export async function replaceSessionMessage(sessionId: string, msgId: string, content: string): Promise<boolean> {
  const base = await getApiBaseUrl()
  const res = await fetch(
    `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(msgId)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) },
  )
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`replace message ${res.status}: ${text || res.statusText}`)
  }
  const body = (await res.json()) as { ok?: boolean }
  return body.ok === true
}

/** Ask the dsh web UI to open one session — the navigating half of a row
 *  click. Best-effort by contract: a backend whose dsh host is still booting,
 *  or a build without the bridge plugin, answers false and the caller keeps
 *  its plain window-open behaviour. */
export async function openSessionInDsh(sessionId: string): Promise<boolean> {
  const base = await getApiBaseUrl()
  try {
    const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/dsh-open`, { method: 'POST' })
    if (!res.ok) return false
    const body = (await res.json()) as { ok?: boolean }
    return body.ok === true
  } catch {
    return false
  }
}

/** One session's record. */
export interface SessionRecord {
  id: string
  persona: string
  model: string
  effort?: string
  createdAt: number
  updatedAt: number
  boundPersona?: string
  active?: boolean
  /** The bound model's dsh effort vocabulary — the console's effort control's
   *  stops. Served with the record so reading them costs no transcript fold. */
  reasoning?: LlmModelReasoningInfo | null
}

export function getSession(id: string): Promise<SessionRecord | null> {
  return restGet(`/api/v1/sessions/${encodeURIComponent(id)}`)
}

export function createSession(body: { id?: string; persona?: string; model?: string } = {}) {
  return restWrite<SessionRecord>('POST', '/api/v1/sessions', body)
}

/** Switch the active session. Downstream (the agent runtime, the Live2D
 *  watcher) reacts to the change; the client's own cache is dropped so the next
 *  read picks the new one up. The desktop's host records the same fact for its
 *  IPC paths — a browser has no host to tell. */
export async function bindSession(id: string) {
  const r = await restWrite<{ ok: boolean }>('POST', `/api/v1/sessions/${encodeURIComponent(id)}/bind`, {})
  if (r.ok) {
    invalidateSettingsCache()
    if (shell !== null) void shell.settings.update({ sessionId: id })
  }
  return r
}

/** Rebind the persona on a session WITHOUT changing the active session — so
 *  picking a character does not kick the user into another conversation. */
export function bindSessionPersona(id: string, persona: string) {
  return restWrite<{ ok: boolean }>('POST', `/api/v1/sessions/${encodeURIComponent(id)}/persona`, { persona })
}

export function deleteSession(id: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/sessions/${encodeURIComponent(id)}`)
}

export function resetSession(id: string) {
  return restWrite<{ ok: boolean }>('POST', `/api/v1/sessions/${encodeURIComponent(id)}/reset`, {})
}
