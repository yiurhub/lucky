/** Agent registry — every running agent has a name + sessionId. The user's
 *  primary session is `"main"`; the `subagent` tool both spawns fresh nested
 *  children into this registry and dispatches to already-registered peers by
 *  `@[name]`. The TUI renders the list; the live2d frontend binds a window
 *  per agent. Held in a module-level Map so any module can read without prop
 *  drilling — write paths are bootstrap (register main), subagent (register
 *  child / dispatch to peer), and graph nodes (status flips on phase
 *  changes). */

export type AgentStatus = "running" | "idle" | "done" | "failed";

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
  /** LangGraph thread_id; also the session dir name and the mem0 agentId. */
  sessionId: string;
  /** Spawning agent's name, or undefined for the top-level `main` agent.
   *  Cycle detection walks the parentName chain to refuse recursive spawns. */
  parentName?: string;
  /** Persona id (memory provider / live2d model). */
  persona: string;
  /** Model id used by the LLM. */
  model: string;
  /** Short label shown in the TUI list panel; from `subagent` `description` or
   *  the LLM's first user prompt for the main agent. */
  description: string;
  status: AgentStatus;
  createdAt: number;
  lastActiveAt: number;
  /** When set, the sub-agent's running loop picks it up at the next turn
   *  boundary and prepends it to the next prompt. The TUI's `/command`
   *  and the API's POST /agents/:name/messages write to this; the loop
   *  reads + clears after consumption. */
  pendingCommand?: string;
  /** Set when the agent's last turn paused on a tool-approval interrupt.
   *  Surfaced via GET /agents so a frontend that reloaded mid-approval can
   *  rehydrate the decision card and resume the paused turn. Cleared when a
   *  resume/fresh message starts, or on abort/failure. */
  pendingApproval?: PendingApprovalWire;
}

const agents = new Map<string, AgentRecord>();

export function registerAgent(record: Omit<AgentRecord, "createdAt" | "lastActiveAt">): void {
  agents.set(record.name, { ...record, createdAt: Date.now(), lastActiveAt: Date.now() });
}

export function unregisterAgent(name: string): void {
  agents.delete(name);
}

export function getAgent(name: string): AgentRecord | undefined {
  return agents.get(name);
}

export function listAgents(): AgentRecord[] {
  return [...agents.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function setAgentStatus(name: string, status: AgentStatus): void {
  const a = agents.get(name);
  if (!a) return;
  a.status = status;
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

/** Walk the parentName chain from `start` and return true if `target`
 *  appears anywhere in it (i.e. spawning `target` under `start` would
 *  create a cycle). The check is O(depth) — agent trees are shallow, so
 *  no caching needed. */
export function wouldCreateCycle(start: string | undefined, target: string): boolean {
  let cur = start;
  const seen = new Set<string>();
  while (cur) {
    if (cur === target) return true;
    if (seen.has(cur)) return true; // pre-existing cycle; bail defensively
    seen.add(cur);
    const a = agents.get(cur);
    cur = a?.parentName;
  }
  return false;
}
