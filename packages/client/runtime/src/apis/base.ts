// Shared base for the API client domain modules: the settings cache that
// backs getApiBaseUrl / getSessionId, plus the friendly-error helper shared
// by the chat and agent SSE streams. The single cached copy is dropped on
// every `settings:updated` broadcast so the next getter re-reads from disk.
import type { Settings } from '@lucky/contracts/types.js'

let cachedSettings: Settings | null = null
let settingsSubscription: (() => void) | null = null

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

async function getSettings(): Promise<Settings> {
  ensureSettingsSubscription()
  if (!cachedSettings) cachedSettings = await window.lucky.settings.get()
  return cachedSettings
}

/** Subscribe to settings:updated ONCE per module lifetime. Idempotent
 *  — repeated calls are no-ops. The subscription drops the cached
 *  settings on every broadcast so the next getter re-reads from disk. */
function ensureSettingsSubscription(): void {
  if (settingsSubscription) return
  // A renderer opened without the preload bridge has no events surface at all.
  const bridge = window.lucky as
    | { events?: { on?: (event: string, cb: () => void) => () => void } }
    | undefined
  if (!bridge?.events?.on) return
  settingsSubscription = bridge.events.on('settings:updated', () => {
    cachedSettings = null
  })
}

export function invalidateSettingsCache(): void {
  cachedSettings = null
}

export async function getApiBaseUrl(): Promise<string> {
  return (await getSettings()).apiBaseUrl
}

export async function getSessionId(): Promise<string> {
  return (await getSettings()).sessionId
}
