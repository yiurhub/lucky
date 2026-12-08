// Backend config defaults the console edits — the values the backend reads
// when it creates a session (`~/.lucky/config.json`'s `defaults`).
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { getBackendUrl } from './base'
import { restEnvelope } from './rest'

/** One entry of dsh's own workspace registry, as the backend projects it. */
export interface WorkspaceOption {
  id: string
  path: string
  title: string
}

export interface CwdConfig {
  /** Default working directory for conversations that name none of their own.
   *  Empty when unset — the backend then falls back to its own process cwd. */
  cwd: string
  /** dsh's workspaces, or `null` while the dsh host is down — the renderer
   *  needs those two apart, and `[]` cannot carry that meaning. */
  workspaces: WorkspaceOption[] | null
}

/** Read the default working directory together with dsh's workspace list. */
export async function getCwdConfig(): Promise<CwdConfig> {
  const base = await getBackendUrl()
  const res = await fetch(`${base}/api/v1/config/cwd`)
  if (!res.ok) throw new Error(`default cwd ${res.status}`)
  const body = (await res.json()) as { cwd?: string; workspaces?: WorkspaceOption[] | null }
  return { cwd: body.cwd ?? '', workspaces: body.workspaces ?? null }
}

/** Persist the default working directory; an empty string clears it. Throws
 *  the backend's message when the path is not an existing directory. */
export async function setDefaultCwd(cwd: string): Promise<string> {
  const base = await getBackendUrl()
  const res = await fetch(`${base}/api/v1/config/cwd`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  })
  const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string }
  if (!res.ok) throw new Error(body.error ?? `default cwd ${res.status}`)
  return body.cwd ?? ''
}

/** Raw ~/.lucky/config.json — the Backend panel's read-only view. The envelope
 *  carries the failure status (0 = backend unreachable). */
export function exportConfig(): Promise<BackendEnvelope<unknown>> {
  return restEnvelope('/api/v1/config/export')
}
