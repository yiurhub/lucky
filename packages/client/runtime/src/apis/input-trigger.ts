// Input-trigger completion proxies — '@' file/session + '/' command sources
// for the pet chat input. Candidates pass through verbatim from the agent
// contract (session candidates carry their canonical mention).
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { getSessionId } from './base'

export interface FileReferenceCandidate {
  path: string
  kind: 'file' | 'directory'
}

export interface SessionReferenceCandidate {
  sessionId: string
  label: string
  cwd?: string
  sameWorkspace: boolean
  createdAt: number
  /** Canonical `@[label](dsh-session:…)` mention serialized into the draft. */
  mention: string
}

export interface CommandDescriptor {
  /** dsh definition identity (`CommandDefinitionId`) for first-party rows the
   *  client owns a localized face for; absent for lucky's own commands. */
  definitionId?: string
  name: string
  description: string
  input?: { hint?: string }
}

/** Completion sources address the session the composer will send to —
 *  `getSessionId()` is the same fallback `streamChat` applies to a chat body
 *  without an explicit `sessionId`. */
async function list<T>(endpoint: string, query: Record<string, unknown>, _signal?: AbortSignal): Promise<T[]> {
  const body = await invoke<T[]>(endpoint, { sessionId: await getSessionId(), ...query })
  return Array.isArray(body) ? body : []
}

export function getFileReferences(query: string, signal?: AbortSignal): Promise<FileReferenceCandidate[]> {
  return list<FileReferenceCandidate>('references.listFileReferences', { query }, signal)
}

export function getSessionReferences(query: string, signal?: AbortSignal): Promise<SessionReferenceCandidate[]> {
  return list<SessionReferenceCandidate>('references.listSessionReferences', { query }, signal)
}

export function getCommandList(signal?: AbortSignal): Promise<CommandDescriptor[]> {
  return list<CommandDescriptor>('references.listCommands', {}, signal)
}
