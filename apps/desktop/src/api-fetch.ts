import { session } from 'electron'
import { t } from './locale.js'

/** Main-process API fetch over Chromium's session stack: the browser-auth
 *  cookie minted when a remote address was signed in rides every request the
 *  same way it rides a window's own fetch. */
export function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  return session.defaultSession.fetch(input, { credentials: 'include', ...init })
}

interface RpcReply<T> {
  readonly result?: {
    readonly ok?: boolean
    readonly value?: T
    readonly error?: { readonly message?: string }
  }
}

/** Call one provider-layer RPC method over the provider server's dsh-wire
 *  HTTP endpoint (`POST /api/<namespace>/<method>`). */
export async function apiRpc<T>(
  baseUrl: string,
  method: string,
  input: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await apiFetch(`${baseUrl}/api/${method.replace('.', '/')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rpcId: '', payload: { args: { input } } }),
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const reply = (await response.json().catch(() => null)) as RpcReply<T> | null
  if (reply?.result?.ok !== true) throw new Error(reply?.result?.error?.message ?? t('rpc.failed'))
  return reply.result.value as T
}
