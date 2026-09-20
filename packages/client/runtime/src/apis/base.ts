// Shared base for the API client domain modules: the friendly-error helper the
// chat and agent SSE streams share, plus the two settings-owned reads — where
// the backend lives and which session this client follows — re-exported here
// because every `api/*` module reaches for them through this module.
export { getApiBaseUrl, getSessionId, invalidateSessionCache as invalidateSettingsCache } from '../stores/client-settings.js'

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
