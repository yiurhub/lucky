// Shared base for the API client domain modules: where the backend lives, which
// session this client follows, and the friendly-error helper the chat and agent
// SSE streams share.
import { getSettings } from '../stores/client-settings.js'

/**
 * Reduce a backend error chunk to a short, human-readable reason. The
 * raw `message` is often a multi-line log dump (troubleshooting URL,
 * nested error JSON, etc.); we surface the inner message string when
 * we can find one, and strip the trailing noise otherwise.
 */
export function friendlyErrorMessage(obj: { errors?: Array<{ message?: string }>; message?: string }): string {
  const raw = obj.errors?.[0]?.message ?? obj.message ?? 'LLM 错误'
  const m = raw.match(/\{[\s\S]*"message"\s*:\s*"([^"]+)"[\s\S]*\}/)
  if (m) return m[1]
  return raw.split('\n\nTroubleshooting')[0].trim() || raw
}

/** The backend's address. The desktop shell's own settings name it — the app
 *  can be pointed at a backend elsewhere — while a browser is served by the
 *  backend itself, so the page's origin is the answer. */
export async function getApiBaseUrl(): Promise<string> {
  return (await getSettings()).apiBaseUrl || location.origin
}

let cachedSessionId: string | null = null

/** The session this client follows: the backend's active one. That flag is the
 *  only authority both hosts share — a browser has no desktop settings file,
 *  and the route that binds a session is what moves it. */
export async function getSessionId(): Promise<string> {
  if (cachedSessionId !== null) return cachedSessionId
  try {
    const res = await fetch(`${await getApiBaseUrl()}/api/v1/sessions`)
    const body = (await res.json()) as { sessions?: Array<{ id: string; active?: boolean }> }
    cachedSessionId = body.sessions?.find(s => s.active)?.id ?? 'main'
  } catch {
    cachedSessionId = 'main'
  }
  return cachedSessionId
}

/** Drop the cached session so the next read re-resolves it — a bind moved it. */
export function invalidateSettingsCache(): void {
  cachedSessionId = null
}
