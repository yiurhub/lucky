/** Agent registry — every live conversation has a name + sessionId. The
 *  user's primary session is `"main"`. Held in a module-level Map so any
 *  module can read without prop drilling — write paths are bootstrap
 *  (register main / persisted defs) and the agents route. */

export type AgentStatus = 'running' | 'idle' | 'done' | 'failed' | 'killed'

export interface AgentRecord {
  /** Globally unique, used as the registry key. */
  name: string
  /** Session id; also the key of the persona binding. */
  sessionId: string
  /** Spawning agent's name, or undefined for the top-level `main` agent. */
  parentName?: string
  /** Short label shown in the agent list; from the persisted def. */
  description: string
  /** User-set conversation title — a projection of the session's dsh
   *  `session/title` record. */
  customTitle?: string
  status: AgentStatus
  createdAt: number
  lastActiveAt: number
}

/** One row of GET /api/v1/agents: the registry fields the list exposes plus
 *  the display bits the route resolves per session. */
export interface AgentListItem extends Pick<
  AgentRecord,
  | 'name'
  | 'sessionId'
  | 'parentName'
  | 'status'
  | 'description'
  | 'createdAt'
  | 'lastActiveAt'
  | 'customTitle'
> {
  /** Bound persona's character name, or null when the session binds none. */
  personaName: string | null
  /** Session-pinned workspace root (the session's cwd). */
  cwd: string | null
  /** Display title: user-set title, else the derived first prompt, else the name. */
  title: string
}

const agents = new Map<string, AgentRecord>()
export function registerAgent(record: Omit<AgentRecord, 'createdAt' | 'lastActiveAt'>): void {
  agents.set(record.name, { ...record, createdAt: Date.now(), lastActiveAt: Date.now() })
}

export function unregisterAgent(name: string): void {
  agents.delete(name)
}

export function getAgent(name: string): AgentRecord | undefined {
  return agents.get(name)
}

/** Every agent, main pinned to the top then most-recently-active first.
 *  This is the wire order served by GET /agents. */
export function listAgents(): AgentRecord[] {
  return [...agents.values()].sort((a, b) => {
    if (a.name === 'main') return -1
    if (b.name === 'main') return 1
    return b.lastActiveAt - a.lastActiveAt
  })
}
