// Adding a new locale = clone the table; adding a new code = add a
// row here (TypeScript will flag missing entries).

import { ERROR_CODES, type ErrorCode } from './error-codes'
import { t } from '@lucky/client-runtime/locales.js'

export interface ErrorCopy {
  /** Toast headline. */
  title: string
  /** How long the toast stays on screen. */
  durationMs: number
  /** Label of the action button. */
  actionLabel: string
}

const COPY: Record<ErrorCode, { title: string; actionLabel: string; durationMs: number }> = {
  [ERROR_CODES.AUTH]: { title: 'error.auth.title', durationMs: 9000, actionLabel: 'error.action.openSettings' },
  [ERROR_CODES.RATE_LIMIT]: { title: 'error.rateLimit.title', durationMs: 6000, actionLabel: 'error.action.retry' },
  [ERROR_CODES.NETWORK]: { title: 'error.network.title', durationMs: 6000, actionLabel: 'error.action.retry' },
  [ERROR_CODES.SERVER]: { title: 'error.server.title', durationMs: 6000, actionLabel: 'error.action.retry' },
  [ERROR_CODES.TIMEOUT]: { title: 'error.timeout.title', durationMs: 6000, actionLabel: 'error.action.retry' },
  [ERROR_CODES.UNKNOWN]: { title: 'error.unknown.title', durationMs: 6000, actionLabel: 'error.action.retry' },
}

export function getErrorCopy(code: ErrorCode): ErrorCopy {
  const entry = Object.hasOwn(COPY, code) ? COPY[code] : COPY[ERROR_CODES.UNKNOWN]
  return { title: t(entry.title), actionLabel: t(entry.actionLabel), durationMs: entry.durationMs }
}
