/**
 * dsh API client — host info, model catalog and the provider-layer host
 * session helpers.
 */

// Load cordis before the dsh declarations: dsh augments cordis's re-exported
// Context, and tsc drops those augmentations when a dsh module resolves
// cordis before the package entry is bound.
import type {} from '@deepseek-ai/cordis'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

/** dsh host info response from the `dsh.info` provider method */
export interface DshInfo {
  ready: boolean
  port?: number
  version?: string
  /** Tokened root URL for the browser-session auth exchange (null on hosts
   *  without the auth bridge). */
  authUrl?: string | null
}

/** SessionEvent types from dsh SessionEventMap */
export type SessionEventType =
  | 'turn/start'
  | 'step/start'
  | 'user/message'
  | 'assistant/chunk'
  | 'assistant/message'
  | 'tool/call'
  | 'tool/result'
  | 'step/end'
  | 'turn/end'
  | 'session/start'
  | 'session/end'

/** Base SessionEvent from dsh */
export interface SessionEvent {
  type: SessionEventType
  seq: number
  time: number
  sessionId: string
  data?: unknown
}

/** turn/start event data */
export interface TurnStartData {
  turn: number
}

/** step/start event data */
export interface StepStartData {
  turn: number
  step: number
}

/** user/message event data */
export interface UserMessageData {
  role: 'user'
  content: string
  attachments?: Array<{ type: string; content: string }>
}

/** assistant/chunk event data */
export interface AssistantChunkData {
  kind: 'reasoning-delta' | 'text-delta'
  delta: string
}

/** assistant/message event data */
export interface AssistantMessageData {
  role: 'assistant'
  content: {
    kind: 'text' | 'reasoning'
    text: string
  }[]
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    reasoningTokens?: number
  }
}

/** tool/call event data */
export interface ToolCallData {
  name: string
  args: string
  callId: string
}

/** tool/result event data */
export interface ToolResultData {
  callId: string
  result: string
  error?: boolean
}

/** Session summary from session.list */
export interface SessionSummary {
  id: string
  model?: string
  createdAt: number
  updatedAt?: number
  title?: string
  firstPrompt?: string
}

/** Session history page response */
export interface SessionHistoryPage {
  events: SessionEvent[]
  hasMore: boolean
  nextCursor?: string
}

/** Fetch dsh host info through the provider layer */
export async function getDshInfo(): Promise<DshInfo> {
  return (await invokeOrNull<DshInfo>('dsh.info')) ?? { ready: false }
}

/** dsh's own model catalog — the provider-grouped list its picker renders, so
 *  a lucky selector offers exactly the routes dsh can serve. `null` while the
 *  host is down (an unavailable catalog must not read as an empty one). */
export async function getModelCatalog(): Promise<ModelCatalog | null> {
  const body = await invokeOrNull<{ catalog?: ModelCatalog | null }>('dsh.modelCatalog')
  return body?.catalog ?? null
}

/** List sessions via the provider layer */
export async function listSessions(_port?: number): Promise<SessionSummary[]> {
  const env = await invokeEnvelope<{ data?: SessionSummary[] }>('sessions.list', { stats: false })
  return env.ok ? (env.data.data ?? []) : []
}

/** Get session history (paginated event replay) */
export async function getSessionHistory(
  sessionId: string,
  opts?: { limit?: number; before?: string },
  _port?: number,
): Promise<SessionHistoryPage> {
  const env = await invokeEnvelope<{
    items?: Array<{ role?: string; createdAt?: number }>
    oldest_cursor?: string | null
    has_more_before?: boolean
  }>(
    'sessions.messages',
    { id: sessionId, limit: opts?.limit ?? 50, ...(opts?.before === undefined ? {} : { before: opts.before }) },
  )
  if (!env.ok) return { events: [], hasMore: false }
  const events = (env.data.items ?? []).map((message, index) => ({
    type: message.role === 'user' ? 'user/message' : message.role === 'assistant' ? 'assistant/message' : 'step/end',
    seq: index,
    time: typeof message.createdAt === 'number' ? message.createdAt : 0,
    sessionId,
    data: message,
  })) as SessionEvent[]
  return {
    events,
    hasMore: env.data.has_more_before ?? false,
    ...(env.data.oldest_cursor ? { nextCursor: env.data.oldest_cursor } : {}),
  }
}

/** Archive/delete a session */
export async function archiveSession(sessionId: string, _port?: number): Promise<boolean> {
  const env = await invokeEnvelope('sessions.delete', { id: sessionId })
  return env.ok
}
