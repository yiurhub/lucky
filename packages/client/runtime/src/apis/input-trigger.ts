// Input-trigger completion proxies — '@' file/session + '/' command sources
// for the pet chat input. Candidates pass through verbatim from the dsh
// host (session candidates carry their canonical mention).
import { getApiBaseUrl, getSessionId } from './base'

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
async function listGet<T>(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<T[]> {
  const base = await getApiBaseUrl()
  const params = new URLSearchParams({ sessionId: await getSessionId(), ...query })
  const res = await fetch(`${base}${path}?${params}`, { signal })
  if (!res.ok) throw new Error(`input-trigger ${path} ${res.status}`)
  const body = (await res.json()) as T[]
  return Array.isArray(body) ? body : []
}

export function getFileReferences(query: string, signal?: AbortSignal): Promise<FileReferenceCandidate[]> {
  return listGet<FileReferenceCandidate>('/api/v1/file-references', { query }, signal)
}

export function getSessionReferences(query: string, signal?: AbortSignal): Promise<SessionReferenceCandidate[]> {
  return listGet<SessionReferenceCandidate>('/api/v1/session-references', { query }, signal)
}

export function getCommandList(signal?: AbortSignal): Promise<CommandDescriptor[]> {
  return listGet<CommandDescriptor>('/api/v1/commands', {}, signal)
}
