// REST access to the backend's `/api/v1/*` routes — the transport every
// settings/capability panel uses. The host's address comes from the page's own
// origin, so the same call works served by the backend (a browser) and by the
// desktop shell (which points its windows at the backend it spawned).
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { errorMessage } from '../utils/error-text.js'
import { getApiBaseUrl } from './base'

/** Backstop for every call — the backend's own bounds (MCP probe 15s, connect
 *  settle 30s) are the real limits; this guarantees a request that never
 *  answers can't hold a panel spinner forever. */
const TIMEOUT_MS = 60_000

/** Timeout-aware error text. */
function failMessage(e: unknown): string {
  return (e as Error).name === 'TimeoutError' ? `后端超过 ${TIMEOUT_MS / 1000}s 未响应` : errorMessage(e)
}

async function send(method: string, path: string, body?: unknown): Promise<Response | { error: string }> {
  try {
    return await fetch(`${await getApiBaseUrl()}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (e) {
    return { error: failMessage(e) }
  }
}

/** Read path — the parsed body, or null on any failure. Callers that must tell
 *  "backend down" from "HTTP 404" use {@link restEnvelope} instead. */
export async function restGet<T>(path: string): Promise<T | null> {
  const res = await send('GET', path)
  if ('error' in res) return null
  if (!res.ok) return null
  return (await res.json()) as T
}

/** Read path that reports its failure: non-2xx and transport errors both come
 *  back as `{ ok: false, status, error }` (status 0 = unreachable). */
export async function restEnvelope<T>(path: string): Promise<BackendEnvelope<T>> {
  const res = await send('GET', path)
  if ('error' in res) return { ok: false, status: 0, error: res.error }
  if (!res.ok) return { ok: false, status: res.status, error: await errorField(res) }
  return { ok: true, data: (await res.json()) as T }
}

/** Write path. The route's own body on success; the envelope on failure, with
 *  `needsAuth` carried through so a probe verdict (401/403 = alive but
 *  unauthenticated) is not flattened into a generic error. */
export async function restWrite<T>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<BackendEnvelope<T>> {
  const res = await send(method, path, body)
  if ('error' in res) return { ok: false, status: 0, error: res.error }
  if (!res.ok) {
    const parsed = await errorBody(res)
    return {
      ok: false,
      status: res.status,
      error: parsed.error ?? `HTTP ${res.status}`,
      needsAuth: parsed.needsAuth,
    }
  }
  return { ok: true, data: (await res.json()) as T }
}

async function errorBody(res: Response): Promise<{ error?: string; needsAuth?: boolean }> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown }
  return {
    error: typeof body.error === 'string' ? body.error : undefined,
    needsAuth: typeof body.needsAuth === 'boolean' ? body.needsAuth : undefined,
  }
}

/** A route whose non-2xx body IS the payload — a probe verdict (401/403/502
 *  are the interesting answers, not failures). The envelope would flatten the
 *  verdict's own fields, so this returns the parsed body whatever the status. */
export async function restVerdict<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T | null> {
  const res = await send(method, path, body)
  if ('error' in res) return null
  return (await res.json().catch(() => null)) as T | null
}

async function errorField(res: Response): Promise<string> {
  return (await errorBody(res)).error ?? `HTTP ${res.status}`
}
