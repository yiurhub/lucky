/** The browser-side twin of `@lucky/util-core/errors.js` — the renderer cannot
 *  import a Node package, but the ladder for reading a message out of an
 *  unknown thrown value has to read the same on both sides. */
import { t } from '@lucky/client-runtime/locales.js'

export function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return error.message
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message
    }
  } catch {
    /* a hostile getter still yields a string, just not a useful one */
  }
  return String(error)
}

type DetailRenderer = (match: RegExpMatchArray) => string

/** Backend/protocol messages thrown by the RPC layer and provider clients,
 *  mapped onto the active locale. First matching row wins; an unrecognised
 *  message is returned verbatim so real diagnostics are never lost. */
const KNOWN_DETAILS: ReadonlyArray<{ pattern: RegExp; render: DetailRenderer }> = [
  { pattern: /^invalid request\.?$/i, render: () => t('error.detail.invalidRequest') },
  { pattern: /^(?:not found|icon not found)\.?$/i, render: () => t('error.detail.notFound') },
  { pattern: /^persona not found\.?$/i, render: () => t('error.detail.personaNotFound') },
  { pattern: /^session not found\.?$/i, render: () => t('error.detail.sessionNotFound') },
  { pattern: /^rule not found\.?$/i, render: () => t('error.detail.ruleNotFound') },
  { pattern: /^model not found\.?$/i, render: () => t('error.detail.modelNotFound') },
  { pattern: /^skill "(.+?)" not found\.?$/i, render: m => t('error.detail.skillNotFound', { name: m[1] }) },
  { pattern: /^voice "(.+?)" not found\.?$/i, render: m => t('error.detail.voiceNotFound', { name: m[1] }) },
  {
    pattern: /^provider "(.+?)" not found — pass baseUrl to create it\.?$/i,
    render: m => t('error.detail.providerNotFoundCreate', { name: m[1] }),
  },
  { pattern: /^provider "(.+?)" not found\.?$/i, render: m => t('error.detail.providerNotFound', { name: m[1] }) },
  {
    pattern: /^model "(.+?)" not found in provider "(.+?)"\.?$/i,
    render: m => t('error.detail.modelNotFoundInProvider', { model: m[1], provider: m[2] }),
  },
  { pattern: /^(?:invalid remote endpoint|remote (?:call failed|streams are not enabled|method unavailable|context is not bound))/i, render: () => t('error.detail.remoteCall') },
  { pattern: /permission denied|notallowed|not allowed/i, render: () => t('error.detail.permissionDenied') },
  { pattern: /failed to fetch|networkerror|network error|econnrefused|econnreset|enotfound|eai_again|fetch failed|load failed/i, render: () => t('error.detail.network') },
  { pattern: /timed? ?out|timeout|etimedout|abort/i, render: () => t('error.detail.timeout') },
]

function knownDetail(raw: string): string | null {
  for (const { pattern, render } of KNOWN_DETAILS) {
    const match = raw.match(pattern)
    if (match) return render(match)
  }
  return null
}

function httpStatusError(status: number, detail?: string): string {
  const detailText = (detail ?? '').replace(/^[:：\s]+/u, '').trim()
  const mappedDetail = detailText === '' ? null : knownDetail(detailText)
  if (mappedDetail !== null) return t('error.detail.httpWithDetail', { detail: mappedDetail, status })
  if (status === 401 || status === 403) return t('error.detail.httpAuth', { status })
  if (status === 404) return t('error.detail.httpNotFound', { status })
  if (status === 429) return t('error.detail.httpRateLimit', { status })
  if (status >= 500) return t('error.detail.httpServer', { status })
  return t('error.detail.http', { status })
}

/** Localized, user-facing description of a thrown value or raw error string.
 *  Known backend/protocol messages map to dictionary copy; anything else is
 *  passed through unchanged as the detail. */
export function localizedError(error: unknown): string {
  const raw = errorMessage(error).trim()
  if (raw === '') return t('error.unknown.title')
  const http = raw.match(/^HTTP\s+(\d{3})(?:\s*[:：]?\s*(.*))?$/i)
  if (http) return httpStatusError(Number(http[1]), http[2])
  return knownDetail(raw) ?? raw
}
