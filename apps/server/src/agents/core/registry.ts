/** Agent registry — every running agent has a name + sessionId. The user's
 *  primary session is `"main"`; the `subagent` tool both spawns fresh nested
 *  children into this registry and dispatches to already-registered peers by
 *  `@[name]`. The TUI renders the list; the live2d frontend binds a window
 *  per agent. Held in a module-level Map so any module can read without prop
 *  drilling — write paths are bootstrap (register main), subagent (register
 *  child / dispatch to peer), and graph nodes (status flips on phase
 *  changes). */

export type AgentStatus = 'running' | 'idle' | 'done' | 'failed' | 'killed';

/** Wire shape of a paused tool approval — mirrors the `interrupt` StreamChunk
 *  approval entry so the frontend can rehydrate its ApprovalCard verbatim. */
export interface PendingApprovalWire {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  riskLevel: string;
  reason: string;
}

export interface AgentRecord {
  /** Globally unique, used as the registry key and the LLM's `@[name]` target. */
  name: string;
  /** Session id; also the session dir name and the mem0 agentId. */
  sessionId: string;
  /** Spawning agent's name, or undefined for the top-level `main` agent.
   *  Recorded on spawn and surfaced in the agent list (wire shape); the
   *  runtime places no restriction on recursive dispatch (CC parity). */
  parentName?: string;
  /** Short label shown in the TUI list panel; from `subagent` `description` or
   *  the LLM's first user prompt for the main agent. */
  description: string;
  /** Conversation type: 'lucky' = the runtime pipeline (default).
   *  Legacy 'aionrs'/'acp' values are normalized to 'lucky' on read.
   *  Undefined behaves as 'lucky'. Persisted in config.json's sessionMeta map (`type`) —
   *  the registry copy is the runtime projection. */
  type?: 'lucky';
  /** CLI spawn spec — present only when a CLI agent is active. Drives the
   *  CLI-proxy runtime (cc-cli spawn + protocol). Persisted in
   *  config.json's sessionMeta map (`cli`) — the registry copy is the runtime projection. */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string };
  /** Project/group label — the sidebar renders conversations sharing a group
   *  under a project-style header. Persisted in config.json's sessionMeta map (`group`) —
   *  registry copy is runtime-only. */
  group?: string;
  /** User-set conversation title. Overrides the auto-derived firstPrompt as
   *  the display title; the agent name is the stable id and is not changed by
   *  a title rename. Persisted as a dsh `session/title` log event —
   *  the registry copy is the in-memory runtime projection, hydrated on load. */
  customTitle?: string;
  /** Custom-agent enable toggle. Default true. */
  enabled?: boolean;
  /** Pinned to the top of the conversation list.
   *  Persisted in config.json's sessionMeta map (`pinned`) — registry copy is runtime-only. */
  pinned?: boolean;
  /** Pinned-section drag order. Persisted in config.json's sessionMeta map (`pinOrder`) —
   *  registry copy is runtime-only. */
  pinOrder?: number;
  /** Assistants-page listing order. Persisted in config.json's sessionMeta map (`sortOrder`) —
   *  registry copy is runtime-only. */
  sortOrder?: number;
  status: AgentStatus;
  createdAt: number;
  lastActiveAt: number;
  /** CC AgentSummary parity — a 3-5 word present-tense summary of the
   *  background agent's most recent action, refreshed every ~30s by a forked
   *  summary call. The TUI/live2d shows it next to the running dot. */
  summary?: string;
  /** When set, the sub-agent's running loop picks it up at the next turn
   *  boundary and prepends it to the next prompt. The TUI's `/command`
   *  writes to this; the loop reads + clears after consumption. */
  pendingCommand?: string;
  /** Set when the agent's last turn paused on a tool-approval interrupt.
   *  Surfaced via GET /agents so a frontend that reloaded mid-approval can
   *  rehydrate the decision card and resume the paused turn. Cleared when a
   *  resume/fresh message starts, or on abort/failure. */
  pendingApproval?: PendingApprovalWire;
  /** True on a `fork` child (CC fork). Copy-on-write: the child was seeded
   *  with its parent's messages into a fresh session, then diverges with its
   *  own compaction. Marks the recursion boundary — a forked agent cannot
   *  fork again (CC `AgentTool.tsx` guard). */
  isFork?: boolean;
}

/** One row of GET /api/v1/agents: the registry fields the list exposes plus
 *  the display bits the route resolves per session. The route builds against
 *  this type and the desktop reads the payload as it, rather than mirroring
 *  the projection. */
export interface AgentListItem extends Pick<
  AgentRecord,
  | 'name'
  | 'sessionId'
  | 'parentName'
  | 'type'
  | 'status'
  | 'description'
  | 'createdAt'
  | 'lastActiveAt'
  | 'pendingApproval'
  | 'cli'
  | 'group'
  | 'customTitle'
  | 'pinOrder'
  | 'sortOrder'
> {
  /** Bound persona's character name, or null when the session binds none. */
  personaName: string | null;
  /** Always sent — the route defaults an unset bit. */
  pinned: boolean;
  /** Session-pinned workspace root (the session's cwd). */
  cwd: string | null;
  /** Display title: user-set title, else the derived first prompt, else the name. */
  title: string;
}

const agents = new Map<string, AgentRecord>();
export function registerAgent(record: Omit<AgentRecord, 'createdAt' | 'lastActiveAt'>): void {
  agents.set(record.name, { ...record, createdAt: Date.now(), lastActiveAt: Date.now() });
}

export function unregisterAgent(name: string): void {
  agents.delete(name);
}

export function getAgent(name: string): AgentRecord | undefined {
  return agents.get(name);
}

/** Every agent, main pinned to the top then most-recently-active first.
 *  main is the user's primary session and the default landing agent, so it
 *  stays anchored at row 0 regardless of activity; the rest mirror OWUI's
 *  "newest activity first" chat ordering by lastActiveAt. This is the wire
 *  order served by GET /agents — the renderer trusts it verbatim. Other
 *  callers (turn.ts name set, namespace.ts sessionId set) are order-
 *  insensitive, so the canonical order is safe for them too. */
export function listAgents(): AgentRecord[] {
  return [...agents.values()].sort((a, b) => {
    if (a.name === 'main') return -1;
    if (b.name === 'main') return 1;
    return b.lastActiveAt - a.lastActiveAt;
  });
}

export function setAgentStatus(name: string, status: AgentStatus): void {
  const a = agents.get(name);
  if (!a) return;
  a.status = status;
  a.lastActiveAt = Date.now();
}

/** Update the agent's CC AgentSummary progress summary (cleared on idle).
 *  No-op for an unknown agent. */
export function setAgentSummary(name: string, summary: string | undefined): void {
  const a = agents.get(name);
  if (!a) return;
  a.summary = summary;
  a.lastActiveAt = Date.now();
}

/** Stash (or clear) a paused tool approval on the agent record. Set when the
 *  streaming turn yields an interrupt; cleared when a resume/fresh turn
 *  starts, or on abort/failure. The frontend reads it via GET /agents to
 *  rehydrate its ApprovalCard after a renderer reload. */
export function setPendingApproval(name: string, approval: PendingApprovalWire | null): void {
  const a = agents.get(name);
  if (!a) return;
  a.pendingApproval = approval ?? undefined;
  a.lastActiveAt = Date.now();
}

export function queueCommand(name: string, message: string): boolean {
  const a = agents.get(name);
  if (!a) return false;
  a.pendingCommand = message;
  a.lastActiveAt = Date.now();
  return true;
}

export function consumeCommand(name: string): string | undefined {
  const a = agents.get(name);
  if (!a?.pendingCommand) return undefined;
  const msg = a.pendingCommand;
  a.pendingCommand = undefined;
  return msg;
}

export function touchAgent(name: string): void {
  const a = agents.get(name);
  if (a) a.lastActiveAt = Date.now();
}

/** Find the agent owning a session (the registry key is name; the chat route
 *  and CLI proxy address sessions). Used by the ACP branch to locate the
 *  agent record + spawn spec from a sessionId. */
export function findAgentBySession(sessionId: string): AgentRecord | undefined {
  for (const a of agents.values()) {
    if (a.sessionId === sessionId) return a;
  }
  return undefined;
}
