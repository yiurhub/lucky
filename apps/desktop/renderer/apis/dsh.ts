/**
 * dsh API client — deepseek-harness conversation tracking integration.
 *
 * Provides:
 * - getDshInfo() - fetch dsh host status (ready, port, version)
 * - RPC client for session.list, session.history, workspace.archiveSession
 *
 * RPC contract (source: deepseek-harness/packages/host/apiproxy/src/api/):
 * - POST /api/<method> with body {rpcId, method, payload}
 * - Response: ServerResponse (always 200, errors in body.error)
 *
 * Source version: @deepseek-ai/dsh-host-apiproxy@0.1.0-rc.6
 */

import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller';
import { getApiBaseUrl } from './base';

/** dsh host info response from GET /api/v1/dsh/info */
export interface DshInfo {
  ready: boolean;
  port?: number;
  version?: string;
  /** Tokened root URL for the browser-session auth exchange (null on hosts
   *  without the auth bridge). */
  authUrl?: string | null;
}

/** ServerResponse wrapper from dsh RPC - errors appear in body, not HTTP status */
export interface ServerResponse<T = unknown> {
  error?: RpcError;
  result?: T;
}

/** RpcError shape from dsh when a call fails */
export interface RpcError {
  code?: number;
  message: string;
  details?: unknown;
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
  | 'session/end';

/** Base SessionEvent from dsh */
export interface SessionEvent {
  type: SessionEventType;
  seq: number;
  time: number;
  sessionId: string;
  data?: unknown;
}

/** turn/start event data */
export interface TurnStartData {
  turn: number;
}

/** step/start event data */
export interface StepStartData {
  turn: number;
  step: number;
}

/** user/message event data */
export interface UserMessageData {
  role: 'user';
  content: string;
  attachments?: Array<{ type: string; content: string }>;
}

/** assistant/chunk event data */
export interface AssistantChunkData {
  kind: 'reasoning-delta' | 'text-delta';
  delta: string;
}

/** assistant/message event data */
export interface AssistantMessageData {
  role: 'assistant';
  content: {
    kind: 'text' | 'reasoning';
    text: string;
  }[];
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
  };
}

/** tool/call event data */
export interface ToolCallData {
  name: string;
  args: string;
  callId: string;
}

/** tool/result event data */
export interface ToolResultData {
  callId: string;
  result: string;
  error?: boolean;
}

/** Session summary from session.list */
export interface SessionSummary {
  id: string;
  model?: string;
  createdAt: number;
  updatedAt?: number;
  title?: string;
  firstPrompt?: string;
}

/** Session history page response */
export interface SessionHistoryPage {
  events: SessionEvent[];
  hasMore: boolean;
  nextCursor?: string;
}

/** Fetch dsh host info from lucky backend proxy */
export async function getDshInfo(): Promise<DshInfo> {
  const base = await getApiBaseUrl();
  try {
    const res = await fetch(`${base}/api/v1/dsh/info`);
    if (!res.ok) {
      // If endpoint doesn't exist yet (dsh host not ready), return not ready
      return { ready: false };
    }
    return (await res.json()) as DshInfo;
  } catch {
    // Network error or endpoint not ready
    return { ready: false };
  }
}

/** dsh's own model catalog — the provider-grouped list its picker renders, so
 *  a lucky selector offers exactly the routes dsh can serve. `null` while the
 *  host is down (an unavailable catalog must not read as an empty one). */
export async function getModelCatalog(): Promise<ModelCatalog | null> {
  const base = await getApiBaseUrl();
  try {
    const res = await fetch(`${base}/api/v1/dsh/model-catalog`);
    if (!res.ok) return null;
    return ((await res.json()) as { catalog?: ModelCatalog | null }).catalog ?? null;
  } catch {
    return null;
  }
}

/** RPC client call helper */
async function rpcCall<T>(method: string, payload: unknown, port?: number): Promise<ServerResponse<T>> {
  if (!port) {
    return { error: { message: 'dsh host not ready' } };
  }
  const rpcId = Math.random().toString(36).substring(7);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rpcId, method, payload }),
    });
    return (await res.json()) as ServerResponse<T>;
  } catch (e) {
    return { error: { message: e instanceof Error ? e.message : String(e) } };
  }
}

/** List sessions from dsh host */
export async function listSessions(port?: number): Promise<SessionSummary[]> {
  const response = await rpcCall<SessionSummary[]>('session.list', {}, port);
  if (response.error) return [];
  return (response.result ?? []) as SessionSummary[];
}

/** Get session history (paginated event replay) */
export async function getSessionHistory(
  sessionId: string,
  opts?: { limit?: number; before?: string },
  port?: number
): Promise<SessionHistoryPage> {
  const response = await rpcCall<{ events: SessionEvent[]; hasMore: boolean; nextCursor?: string }>(
    'session.history',
    { sessionId, limit: opts?.limit ?? 50, before: opts?.before },
    port
  );
  if (response.error) {
    return { events: [], hasMore: false };
  }
  const result = response.result as { events?: SessionEvent[]; hasMore?: boolean; nextCursor?: string } | undefined;
  return {
    events: result?.events ?? [],
    hasMore: result?.hasMore ?? false,
    nextCursor: result?.nextCursor,
  };
}

/** Archive/delete a session */
export async function archiveSession(sessionId: string, port?: number): Promise<boolean> {
  const response = await rpcCall<void>('workspace.archiveSession', { sessionId }, port);
  return !response.error;
}
