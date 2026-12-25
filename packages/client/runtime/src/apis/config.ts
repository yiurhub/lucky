// Backend config defaults the console edits — the values the backend reads
// when it creates a session (`~/.lucky/config.json`'s `defaults`).
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { invoke, invokeEnvelope } from '@lucky/client-runtime/remote/index.js'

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
  const body = await invoke<{ cwd?: string; workspaces?: WorkspaceOption[] | null }>('config.cwd')
  return { cwd: body?.cwd ?? '', workspaces: body?.workspaces ?? null }
}

/** Persist the default working directory; an empty string clears it. Throws
 *  the backend's message when the path is not an existing directory. */
export async function setDefaultCwd(cwd: string): Promise<string> {
  const body = await invoke<{ cwd?: string }>('config.setCwd', { cwd })
  return body?.cwd ?? ''
}

/** Raw ~/.lucky/config.json — the Backend panel's read-only view. The envelope
 *  carries the failure status (0 = backend unreachable). */
export function exportConfig(): Promise<BackendEnvelope<unknown>> {
  return invokeEnvelope('config.export')
}
