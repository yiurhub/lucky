// Multi-agent API. Each live2d window can be bound to a registered agent.
// The `agents` panel in settings shows the full list with status and
// supports create / delete / message. The backend at /api/v1/agents is the
// source of truth; the renderer keeps a 2 s polling cache so the panel
// reflects the registry without an explicit refresh.
import { fetchEventSource } from '@microsoft/fetch-event-source';
import { classifyErrorMessage, type ErrorCode } from '../utils/error-codes';
import { friendlyErrorMessage, getApiBaseUrl } from './base';

export type AgentStatus = 'running' | 'idle' | 'done' | 'failed';

export interface AgentRecord {
  name: string;
  sessionId: string;
  parentName?: string;
  status: AgentStatus;
  description: string;
  createdAt: number;
  lastActiveAt: number;
  /** Set by /command — surfaces a "⏎" badge in the panel. */
  pendingCommand?: string;
  /** Display name of the agent's bound persona (character name), resolved
   *  server-side from the persona id. Shown in the chat header / message
   *  author label instead of the agent (session) identifier. */
  personaName?: string | null;
  /** Conversation type: 'lucky' = lucky runtime (default), 'acp' = ACP/CLI agent. */
  type?: 'acp' | 'lucky';
  /** CLI spawn spec — present on `type:'acp'` agents (command/args/env). */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };
  /** Optional group label. */
  group?: string;
  /** User-set conversation title. When set it overrides the derived firstPrompt; the agent `name` (the id) is unchanged. */
  customTitle?: string;
  /** Resolved display title = customTitle || firstPrompt || name. Surfaced on GET /agents; the chat header + sider label read this, `personaName` is separate for the avatar. */
  title?: string;
  /** Pinned to the top of the conversation list (conversations.pinned). */
  pinned?: boolean;
  /** Pinned-section drag order (extra.sortOrder parity). */
  pinOrder?: number;
  /** Assistants-page listing order (AssistantListItem.sort_order). */
  sortOrder?: number;
  /** Session-pinned workspace root (session.json cwd) — the Explorer column's
   *  bound root, server-side (conversation extra.workspace parity). */
  cwd?: string | null;
}

/** 2 s polling cache. Cheap (~few hundred bytes per response) and
 *  avoids the complexity of a WebSocket subscription for what is
 *  effectively a status display. The first read kicks off the
 *  poll; subsequent reads share the same in-flight promise. */
let agentsCache: { ts: number; data: AgentRecord[]; inflight: Promise<AgentRecord[]> | null } | null = null;
const AGENTS_POLL_MS = 2_000;

export async function listAgents(force = false): Promise<AgentRecord[]> {
  const now = Date.now();
  if (!force && agentsCache && now - agentsCache.ts < AGENTS_POLL_MS) {
    return agentsCache.data;
  }
  if (agentsCache?.inflight) return agentsCache.inflight;
  const inflight = (async (): Promise<AgentRecord[]> => {
    const base = await getApiBaseUrl();
    try {
      const res = await fetch(`${base}/api/v1/agents`);
      if (!res.ok) throw new Error(`agents list ${res.status}`);
      const body = (await res.json()) as { agents?: AgentRecord[] };
      const data = body.agents ?? [];
      agentsCache = { ts: Date.now(), data, inflight: null };
      return data;
    } catch {
      // Backend offline — keep the last known list rather than wiping.
      if (agentsCache) return agentsCache.data;
      return [];
    } finally {
      if (agentsCache) agentsCache.inflight = null;
    }
  })();
  if (agentsCache) agentsCache.inflight = inflight;
  else agentsCache = { ts: now, data: [], inflight };
  return inflight;
}

export interface CreateAgentInput {
  name: string;
  description?: string;
  model?: string;
  parentName?: string;
  /** Conversation type — 'acp' for an ACP/CLI agent. */
  type?: 'acp' | 'lucky';
  /** CLI spawn spec for acp agents. */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };
  /** Bind the new agent to an existing session (it inherits that session's
   *  history) instead of allocating a fresh one. Omit for a standalone agent. */
  sessionId?: string;
}

export async function createAgent(input: CreateAgentInput): Promise<AgentRecord> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`create agent ${res.status}: ${text || res.statusText}`);
  }
  // Invalidate the poll cache so the next listAgents() fetches fresh.
  agentsCache = null;
  const body = (await res.json()) as { name: string };
  // The POST returns { ok, name } — refetch to get the full record.
  const all = await listAgents(true);
  const found = all.find((a) => a.name === body.name);
  if (!found) throw new Error(`created agent "${body.name}" not in list`);
  return found;
}

export async function deleteAgent(name: string): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '');
    throw new Error(`delete agent ${res.status}: ${text || res.statusText}`);
  }
  agentsCache = null;
}

/** Rename an agent (ChatTitleEditor parity). The backend moves the
 *  registry entry + def file; the session and its history are untouched. Used by
 *  the settings agent-management panel to rename the agent id. */
export async function renameAgent(oldName: string, nextName: string): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(oldName)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nextName }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `rename agent ${res.status}: ${res.statusText}`);
  }
  agentsCache = null;
}

/** Set the conversation display title (ChatTitleEditor parity). The agent
 *  `name` (registry id / route / workspace-binding key) is unchanged — only the
 *  title flips, so no URL or binding migration is needed. Pass null/empty to
 *  clear it and fall back to the derived firstPrompt. */
export async function setAgentCustomTitle(name: string, title: string | null): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, customTitle: title || null }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `set agent title ${res.status}: ${res.statusText}`);
  }
  agentsCache = null;
}

/** Pin / unpin a conversation (conversations.pinned parity — the backend
 *  persists it; no localStorage). */
export async function setAgentPinned(name: string, pinned: boolean): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, pinned }),
  });
  if (!res.ok) throw new Error(`set agent pinned ${res.status}`);
  agentsCache = null;
}

/** Persist a pinned row's drag order (extra.sortOrder parity). */
export async function setAgentPinOrder(name: string, pinOrder: number): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, pinOrder }),
  });
  if (!res.ok) throw new Error(`set agent pin order ${res.status}`);
  agentsCache = null;
}

/** Persist the assistants-page listing order (sort_order parity). */
export async function setAgentSortOrder(name: string, sortOrder: number): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, sortOrder }),
  });
  if (!res.ok) throw new Error(`set agent sort order ${res.status}`);
  agentsCache = null;
}

/** Bind / clear the conversation workspace (conversation extra.workspace
 *  parity — persisted as the session's cwd, not localStorage). */
export async function setAgentWorkspace(name: string, cwd: string | null): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}/cwd`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  });
  if (!res.ok) throw new Error(`set agent workspace ${res.status}`);
  agentsCache = null;
}

/** Update an agent's name + description in one call (assistant-editor save).
 *  The backend PUT accepts both; the session/history are untouched. */
export async function updateAgent(name: string, patch: { name?: string; description?: string }): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/agents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: patch.name ?? name, description: patch.description ?? '' }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `update agent ${res.status}: ${res.statusText}`);
  }
  agentsCache = null;
}

/** Wipe an agent's conversation context (checkpoints + file-history + memory)
 *  without removing the agent — open-webui "New Chat" / Claude Code `/clear`.
 *  The agent row stays; its thread starts fresh on the next message. */
export async function clearAgentContext(sessionId: string): Promise<void> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/reset`, { method: 'POST' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`clear context ${res.status}: ${text || res.statusText}`);
  }
}

export interface AgentStreamHandlers {
  /** Token callback - receives the token text and the agent name (if present).
   *  When agent is undefined/null, it's the home agent's stream. When set,
   *  it's a peer agent's token (from a subagent dispatch). */
  onToken?: (t: string, agent?: string) => void;
  onError: (e: Error) => void;
  /** Non-token control chunks (tool_start / tool_end / thinking / interrupt /
   *  phase / message_start). Same shape the agent emits on /api/v1/chat. */
  onControl?: (chunk: unknown) => void;
  /** Fired with the assistant message's backend id when the stream emits
   *  `message_start` - lets the caller stamp the real id onto the streaming
   *  bubble so the just-generated reply is immediately deletable/editable. */
  onMessageStart?: (id: string, agent?: string) => void;
  /** Raw-frame callback for the pipeline: receives every parsed SSE
   *  object (an IResponseMessage) BEFORE `dispatchAgentChunk` interprets it.
   *  When set, the legacy token/control dispatch is skipped entirely — the
   *  `transformMessage` + `mergeLiveMessage` consumer owns the frame. */
  onFrame?: (frame: ParsedChunk) => void;
}

/** One parsed SSE chunk from POST /api/v1/chat. The backend emits the same
 *  wire format regardless of caller, so this shape is shared by the live
 *  `streamAgentMessage` path and the cross-window mirror (the pet forwards
 *  these objects verbatim). */
export type ParsedChunk = {
  token?: string;
  error?: string;
  type?: string;
  content?: string;
  agent?: string;
  id?: string;
  errors?: Array<{ message?: string; node?: string }>;
  message?: string;
};

/** Dispatch one parsed SSE chunk to the agent-stream handlers — the single
 *  interpreter for /api/v1/chat's wire format. Used by both the live
 *  `streamAgentMessage` path and the cross-window mirror so they can never
 *  drift apart on chunk classification. Throws on error chunks; the caller's
 *  try/catch routes the throw to `onError`. */
export function dispatchAgentChunk(obj: ParsedChunk, handlers: AgentStreamHandlers): void {
  const agent = typeof obj.agent === 'string' ? obj.agent : undefined;
  if (obj.token) {
    handlers.onToken?.(obj.token, agent);
    return;
  }
  if (obj.type === 'token' && typeof obj.content === 'string') {
    // Object-form token chunk (the agent also yields {type:'token', content}
    // alongside the string short-form). Normalise here so callers' onControl
    // only ever sees true control chunks (tool / thinking / interrupt / …).
    handlers.onToken?.(obj.content, agent);
    return;
  }
  if (obj.type === 'message_start' && typeof obj.id === 'string' && obj.id) {
    handlers.onMessageStart?.(obj.id, agent);
    handlers.onControl?.(obj);
    return;
  }
  if (obj.error) throw new Error(obj.error);
  if (obj.type === 'error' || (Array.isArray(obj.errors) && obj.errors.length > 0)) {
    const friendly = friendlyErrorMessage(obj);
    const err = new Error(friendly) as Error & { code?: ErrorCode };
    err.code = classifyErrorMessage(friendly);
    throw err;
  }
  handlers.onControl?.(obj);
}

/** Stream a single-agent turn from the shared POST /api/v1/chat route —
 *  the agent's session id selects the conversation, so there is no separate
 *  per-agent messages endpoint (it duplicated /chat's wire). Same SSE stream
 *  as streamChat (token / control chunks / [DONE]). Peer agents are reached
 *  by the home agent's own `subagent` tool (its result comes back as a tool
 *  chunk in this same stream) — no client-side fan-out. Pass `resume` to
 *  continue a paused turn (tool approval) — `prompt` is ignored server-side
 *  when resuming. */
export async function streamAgentMessage(
  sessionId: string,
  prompt: string,
  handlers: AgentStreamHandlers,
  opts?: {
    signal?: AbortSignal;
    /** Continue generating the last assistant message (no new HumanMessage). */
    continue?: boolean;
    /** Renderer-side passthrough tool schemas (e.g. live2d_expression) — the
     *  backend exposes them to the LLM and emits tool_start for the renderer
     *  to execute. */
    tools?: unknown[];
    resume?: {
      approved?: boolean;
      behavior?: 'allow' | 'deny';
      option?: 'accept-once' | 'accept-session' | 'reject';
      destination?: 'userSettings' | 'projectSettings' | 'localSettings' | 'session';
      selected?: number;
      custom?: string;
      feedback?: string;
      /** CC AskUserQuestion multi-question reply (questionText → answer).
       *  Mirrors `MessageBody.resume.answers` server-side; without this
       *  the backend ask tool falls back to "(no answer)". */
      answers?: Record<string, string>;
    };
    /** Multimodal content blocks (OpenAI shape). When present the backend
     *  builds the turn's HumanMessage from these instead of the text prompt —
     *  attachments ride as data URLs and are externalised to blob storage at
     *  checkpoint time. */
    content?: unknown[];
  }
): Promise<void> {
  const base = await getApiBaseUrl();
  const isContinue = !!opts?.continue;
  const isResume = !!opts?.resume;
  // No user-message id on the wire (Hermes/CC parity — the backend mints the
  // HumanMessage id; the renderer's optimistic bubble keeps its own transient
  // key, `loading_id` role, and adopts the archive id on the next
  // history read).
  const body: Record<string, unknown> = { sessionId, message: isResume || isContinue ? '' : prompt, stream: true };
  if (opts?.resume) body.resume = opts.resume;
  if (isContinue) body.continue = true;
  if (opts?.content && opts.content.length > 0) body.content = opts.content;
  if (opts?.tools && opts.tools.length > 0) body.tools = opts.tools;
  await fetchEventSource(`${base}/api/v1/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: opts?.signal,
    onmessage(ev) {
      if (ev.data === '[DONE]') return;
      try {
        const obj = JSON.parse(ev.data) as ParsedChunk;
        // pipeline consumes raw IResponseMessage frames directly.
        if (handlers.onFrame) {
          handlers.onFrame(obj);
          return;
        }
        dispatchAgentChunk(obj, handlers);
      } catch (e) {
        if (e instanceof Error) handlers.onError(e);
      }
    },
    onerror(err) {
      const e = err instanceof Error ? err : new Error(String(err));
      handlers.onError(e);
      throw e;
    },
  });
}

export function invalidateAgentsCache(): void {
  agentsCache = null;
}
