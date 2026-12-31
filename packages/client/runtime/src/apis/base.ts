// Shared base for the API client domain modules: the friendly-error helper the
// chat stream shares, plus the two settings-owned reads — where the backend
// lives and which session this client follows — re-exported here because every
// `api/*` module reaches for them through this module.
import { getBackendUrl, getSessionId, invalidateSessionCache } from '@lucky/client-runtime/stores/client-settings.js'
import { t } from '@lucky/client-runtime/locales.js'

export { getBackendUrl, getSessionId, invalidateSessionCache as invalidateSettingsCache }

let agentSearch: string | undefined
let agentPromise: Promise<string> | null = null

/** The session this window follows: its own `?agent=` when it has one (a
 *  per-agent pet window), otherwise the backend's active session. */
export function windowSessionId(): Promise<string> {
  const search = location.search
  if (agentSearch !== search) {
    agentSearch = search
    const agent = new URLSearchParams(search).get('agent')
    agentPromise = agent && agent !== 'main' ? Promise.resolve(agent) : null
  }
  return agentPromise ?? getSessionId()
}

/**
 * Reduce a backend error chunk to a short, human-readable reason. The
 * raw `message` is often a multi-line log dump (troubleshooting URL,
 * nested error JSON, etc.); we surface the inner message string when
 * we can find one, and strip the trailing noise otherwise.
 */
export function friendlyErrorMessage(obj: { errors?: Array<{ message?: string }>; message?: string }): string {
  const raw = obj.errors?.[0]?.message ?? obj.message ?? t('error.llm')
  const m = raw.match(/\{[\s\S]*"message"\s*:\s*"([^"]+)"[\s\S]*\}/)
  if (m) return m[1]
  return raw.split('\n\nTroubleshooting')[0].trim() || raw
}
