// Sessions API — history transcript, token stats, session list, and
// per-message edits over the provider RPC endpoint.
import type { AgentModelReasoning } from '@lucky/agent-contract'
import type { MessageCursorPage } from '@lucky/contracts/types.js'
import type {
  SessionAttachment,
  SessionListItem,
  SessionMessage,
  SessionStats as BaseSessionStats,
} from '@lucky/session'
import { invoke, invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'
import { setActiveSession } from '@lucky/client-runtime/stores/client-settings.js'
import { openShellWindow, shell } from '@lucky/client-runtime/host.js'

/** One row from the session history read — the backend's own message
 *  and attachment shapes under this module's names. Used by the agents panel
 *  to rehydrate a thread after a renderer reload. */
export type SessionHistoryAttachment = SessionAttachment
export type SessionHistoryMessage = SessionMessage

/** Fetch a session's full archived transcript. Best-effort — the caller
 *  maps roles into its own message model and tolerates a fetch failure. */
export async function getSessionHistory(sessionId: string): Promise<SessionHistoryMessage[]> {
  const body = await invoke<{ messages?: SessionHistoryMessage[] }>('sessions.history', { id: sessionId })
  return body.messages ?? []
}

/** One cursor-paged transcript window — the backend's page shape. `before` =
 *  the oldest loaded message id → the page strictly before it; `anchorMessageId`
 *  → a window centred on that message; `contentMode: 'compact'` skips
 *  attachment inflation (the anchor-rail metadata fetch). */
export type SessionMessagePage = MessageCursorPage
export async function getSessionMessages(
  sessionId: string,
  opts?: { limit?: number; before?: string; anchorMessageId?: string; contentMode?: 'compact' | 'full' },
): Promise<SessionMessagePage> {
  const body = await invoke<SessionMessagePage>('sessions.messages', {
    id: sessionId,
    limit: opts?.limit,
    before: opts?.before,
    anchorMessageId: opts?.anchorMessageId,
    contentMode: opts?.contentMode,
  })
  return {
    items: body.items,
    oldest_cursor: body.oldest_cursor ?? null,
    newest_cursor: body.newest_cursor ?? null,
    has_more_before:  body.has_more_before,
    has_more_after:  body.has_more_after,
  }
}

/** Per-session token accounting — the server's own contract. The reasoning
 *  vocabulary a control needs rides the session record (`getSession`), not
 *  this: the stats read folds the transcript. */
export type SessionStats = BaseSessionStats & { contextPressure?: SessionListItem['contextPressure'] }

/** Fetch a session's token stats. Used by the agents panel header badge;
 *  refreshed after each turn so the context-window meter stays current. */
export async function getSessionStats(sessionId: string): Promise<SessionStats> {
  return invoke<SessionStats>('sessions.stats', { id: sessionId })
}

/** One row from the session list — the server's own row type. */
export type { SessionListItem }

/** List existing sessions — used by the create-agent modal's "bind to an
 *  existing session" selector. */
export async function listSessions(options: { stats?: boolean } = {}): Promise<SessionListItem[]> {
  const body = await invoke<{ data?: SessionListItem[] }>('sessions.list', {
    stats: options.stats === false ? '0' : '1',
  })
  return body.data ?? []
}

/** Set the per-session model. Takes effect on the next invoke. Empty modelId
 *  clears the override so the session falls back to config primary. */
export async function setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
  const r = await invokeEnvelope<{ ok: boolean }>('sessions.setModel', { id: sessionId, modelId })
  return r.ok
}

/** Set the per-session reasoning effort — a dsh effort id from the bound
 *  model's reasoning metadata, or "auto" to clear the override so the model
 *  default applies. Takes effect on the next invoke. */
export async function setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
  const r = await invokeEnvelope<{ ok: boolean }>('sessions.setEffort', { id: sessionId, effort })
  return r.ok
}

/** Delete one message from a session. The dsh log is append-only, so the
 *  backend currently answers `ok: false` — a caller treats false as "not
 *  supported" rather than "not found". The message id is the session log's
 *  message id, which history already returns. */
export async function deleteSessionMessage(sessionId: string, msgId: string): Promise<void> {
  await invoke('sessions.deleteMessage', { id: sessionId, msgId })
}

/** Truncate a session at `fromMessageId` (inclusive) — the regenerate /
 *  edit-resend primitive. Returns false while the backend's append-only log
 *  makes it a no-op; a caller that gets false re-sends the edited text as a
 *  fresh turn once the backend can drop the old one. */
export async function truncateSession(sessionId: string, fromMessageId: string): Promise<boolean> {
  const body = await invoke<{ ok?: boolean }>('sessions.truncate', { id: sessionId, fromMessageId })
  return body.ok === true
}

/** Replace one message's content in place (no rerun) - the edit "Save" path.
 *  Returns false while the backend's append-only log makes it a no-op. */
export async function replaceSessionMessage(sessionId: string, msgId: string, content: string): Promise<boolean> {
  const body = await invoke<{ ok?: boolean }>('sessions.replaceMessage', { id: sessionId, msgId, content })
  return body.ok === true
}

/** Ask the dsh web UI to open one session — the navigating half of a row
 *  click. In the desktop the shell owns the agents window: main calls the
 *  page global lucky's dsh client bundle exposes, which runs dsh's own
 *  uiWorkspace.openSession inside the page. A browser has no shell — the
 *  click just opens the dsh UI tab, whose own restore logic applies. */
export function openSessionInDsh(sessionId: string): void {
  if (shell?.dsh !== undefined) {
    void shell.dsh.openSession(sessionId)
    return
  }
  openShellWindow('agents')
}

/** One session's record. */
export interface SessionRecord {
  id: string
  persona: string
  model: string
  effort?: string
  title?: string
  createdAt: number
  updatedAt: number
  boundPersona?: string
  active?: boolean
  /** The bound model's dsh effort vocabulary — the console's effort control's
   *  stops. Served with the record so reading them costs no transcript fold. */
  reasoning?: AgentModelReasoning | null
}

/** The backend's active-session flag — the conversation every window follows. */
export async function getActiveSessionId(): Promise<string> {
  const body = await invokeOrNull<{ id?: unknown }>('sessions.active')
  return typeof body?.id === 'string' ? body.id : ''
}

export function getSession(id: string): Promise<SessionRecord | null> {
  return invokeOrNull<SessionRecord>('sessions.get', { id })
}

export function createSession(body: { id?: string; persona?: string; model?: string } = {}) {
  return invokeEnvelope<SessionRecord>('sessions.create', { ...body })
}

/** Switch the active session. Downstream (the agent runtime, the Live2D
 *  watcher) reacts to the change; the id is the answer, so the follow-up read
 *  is seeded with it rather than resolved off the backend (which costs a list
 *  fold). The desktop's host records the same fact for its IPC paths — a
 *  browser has no host to tell. */
export async function bindSession(id: string) {
  const r = await invokeEnvelope<{ ok: boolean }>('sessions.bind', { id })
  if (r.ok) {
    setActiveSession(id)
    if (shell !== null) void shell.settings.update({ sessionId: id })
  }
  return r
}

/** Rebind the persona on a session WITHOUT changing the active session — so
 *  picking a character does not kick the user into another conversation. */
export function bindSessionPersona(id: string, persona: string) {
  return invokeEnvelope<{ ok: boolean }>('sessions.setPersona', { id, persona })
}

export function deleteSession(id: string) {
  return invokeEnvelope<{ ok: boolean }>('sessions.delete', { id })
}

export function resetSession(id: string) {
  return invokeEnvelope<{ ok: boolean }>('sessions.reset', { id })
}
