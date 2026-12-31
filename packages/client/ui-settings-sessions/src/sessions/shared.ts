// Shared types and helpers for the Sessions panel sub-components.

import type { SessionListItem } from '@lucky/session'
import { t } from '@lucky/ui-settings-sessions/locales.js'

/** One session row as returned by the backend's list endpoint — its own row
 *  type, not a mirror of it. */
export type Session = SessionListItem

/** Locale-aware short timestamp: 刚刚 / N 分钟前 / N 小时前 / 日期. */
export function fmtTimeShort(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60_000) return t('time.justNow')
  if (diff < 3_600_000) return t('time.minutesAgo', { n: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('time.hoursAgo', { n: Math.floor(diff / 3_600_000) })
  return new Date(ts).toLocaleDateString()
}
