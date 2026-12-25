// Provider-row usage readout — port of cc-switch's `UsageFooter` plus its
// `toQuotaTier` / `TierBadge` pair. A token-plan row renders the same tier
// badges as the subscription footers; every other template renders the script's
// used / remaining / unit fields.

import { useEffect, useRef, useState } from 'react'
import type { UsageScript } from '@lucky/settings'
import { TEMPLATE_TYPES } from '@lucky/settings'
import type { UsageData } from '@lucky/api-types'
import { Icon } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useProviderUsage } from './usage-query'

const sc = makeScoped(css)

const RELATIVE_TICK_MS = 30_000

/** cc-switch's tier label map. */
const TIER_LABELS: Record<string, string> = {
  five_hour: '5小时',
  weekly_limit: '7天',
  monthly: '每月',
}

interface Tier {
  name: string
  utilization: number
  resetsAt: string | null
  usedValueUsd?: number | null
  maxValueUsd?: number | null
  planLabel?: string | null
}

/** `extra` carries either the ISO reset time or, when the provider reports USD
 *  amounts, a JSON blob the tier badge decodes. */
function toTier(data: UsageData): Tier {
  const extra = data.extra ?? ''
  const base = { name: data.planName ?? '', utilization: data.used ?? 0 }
  if (extra.startsWith('{')) {
    try {
      const parsed = JSON.parse(extra) as Partial<Tier> & { resetsAt?: string | null }
      return {
        ...base,
        resetsAt: parsed.resetsAt ?? null,
        usedValueUsd: parsed.usedValueUsd ?? null,
        maxValueUsd: parsed.maxValueUsd ?? null,
        planLabel: parsed.planLabel ?? null,
      }
    } catch {
      /* fall through to the plain-string form */
    }
  }
  return { ...base, resetsAt: extra || null }
}

/** Compact reset countdown — "3d12h" past a day, "2h30m" past an hour, else
 *  minutes. Null once the window has already reset. */
export function countdownStr(resetsAt: string | null): string | null {
  if (!resetsAt) return null
  const diffMs = new Date(resetsAt).getTime() - Date.now()
  if (!(diffMs > 0)) return null
  const hours = Math.floor(diffMs / 3_600_000)
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000)
  if (hours > 24) return `${Math.floor(hours / 24)}d${hours % 24}h`
  return hours > 0 ? `${hours}h${minutes}m` : `${minutes}m`
}

function timeAgo(at: number | null, now: number): string {
  if (!at) return '从未更新'
  const s = Math.max(0, Math.floor((now - at) / 1000))
  if (s < 60) return '刚刚'
  if (s < 3_600) return `${Math.floor(s / 60)}分钟前`
  if (s < 86_400) return `${Math.floor(s / 3_600)}小时前`
  return `${Math.floor(s / 86_400)}天前`
}

/** Utilization severity, at cc-switch's thresholds. */
function severity(utilization: number): string {
  if (utilization >= 90) return 'is-critical'
  if (utilization >= 70) return 'is-warn'
  return 'is-ok'
}

/** Remaining-value severity for the generic (non-plan) row. */
function remainingSeverity(remaining: number, total: number, expired: boolean): string {
  if (expired) return 'is-critical'
  return remaining < total * 0.1 ? 'is-warn' : 'is-ok'
}

function TierBadge({ tier }: { tier: Tier }): React.JSX.Element {
  const label = TIER_LABELS[tier.name] ?? tier.name
  const countdown = countdownStr(tier.resetsAt)
  const usedUsd = tier.usedValueUsd
  const maxUsd = tier.maxValueUsd
  return (
    <span className={sc('cp-usage-tier')}>
      <span className={sc('cp-usage-label')}>{label}</span>
      <span className={sc(`cp-usage-value ${severity(tier.utilization)}`)}>{Math.round(tier.utilization)}%</span>
      {usedUsd != null && maxUsd != null ? (
        <span>
          (${usedUsd.toFixed(2)}/${maxUsd.toFixed(2)})
        </span>
      ) : null}
      {countdown ? <span className={sc('cp-usage-reset')}>{countdown}</span> : null}
    </span>
  )
}

export function UsageFooter({
  providerId,
  script,
  isDefault,
}: {
  providerId: string
  script: UsageScript
  isDefault: boolean
}): React.JSX.Element | null {
  const [inView, setInView] = useState(false)
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!script.enabled) return
    const el = sentinelRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) {
        setInView(true)
        io.disconnect()
      }
    }, { rootMargin: '200px' })
    io.observe(el)
    return () => { io.disconnect() }
  }, [script.enabled])
  if (!script.enabled) return null
  return (
    <>
      <div ref={sentinelRef} className={sc('cp-usage-sentinel')} aria-hidden />
      <UsageFooterBody providerId={providerId} script={script} isDefault={isDefault} enabled={inView} />
    </>
  )
}

function UsageFooterBody({
  providerId,
  script,
  isDefault,
  enabled,
}: {
  providerId: string
  script: UsageScript
  isDefault: boolean
  enabled: boolean
}): React.JSX.Element | null {
  const { usage, loading, isError, lastQueriedAt, refetch } = useProviderUsage(providerId, {
    enabled,
    // The polling repeat belongs to the default provider alone.
    autoQueryInterval: isDefault ? (script.autoQueryInterval ?? 0) : 0,
  })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!lastQueriedAt) return
    const timer = window.setInterval(() => { setNow(Date.now()) }, RELATIVE_TICK_MS)
    return () => { window.clearInterval(timer) }
  }, [lastQueriedAt])

  if (!script.enabled || (!usage && !isError)) return null

  const refresh = (
    <button
      type="button"
      className={sc(`cp-usage-refresh${loading ? ' is-busy' : ''}`)}
      onClick={(e) => {
        e.stopPropagation()
        refetch()
      }}
      disabled={loading}
      title="刷新用量"
      aria-label={`刷新 ${providerId} 的用量`}
    >
      <Icon name="refresh" size={12} />
    </button>
  )

  if (!usage || !usage.success) {
    const message = usage?.error ?? '用量查询失败'
    return (
      <div className={sc('cp-usage')}>
        <span className={sc('cp-usage-tail')}>
          <span className={sc('cp-usage-state is-failed')} title={message}>
            <Icon name="alert-triangle" size={11} /> {message}
          </span>
          {refresh}
        </span>
      </div>
    )
  }

  const rows = usage.data ?? []
  if (rows.length === 0) return null

  if (script.templateType === TEMPLATE_TYPES.TOKEN_PLAN) {
    const tiers = rows.map(toTier)
    return (
      <div className={sc('cp-usage')}>
        <div className={sc('cp-usage-tiers')}>
          {tiers[0]?.planLabel ? <span className={sc('cp-usage-plan')}>💰 {tiers[0].planLabel}</span> : null}
          {tiers.map((tier, i) => (
            <TierBadge key={`${tier.name}-${i}`} tier={tier} />
          ))}
        </div>
        <span className={sc('cp-usage-tail')}>
          <span className={sc('cp-usage-time')}>{timeAgo(lastQueriedAt, now)}</span>
          {refresh}
        </span>
      </div>
    )
  }

  const first = rows[0]
  const total = first.total ?? first.remaining ?? 0
  return (
    <div className={sc('cp-usage')}>
      {first.used != null ? (
        <span className={sc('cp-usage-tier')}>
          <span className={sc('cp-usage-label')}>已用</span>
          <span className={sc('cp-usage-plain')}>{first.used.toFixed(2)}</span>
        </span>
      ) : null}
      {first.remaining != null ? (
        <span className={sc('cp-usage-tier')}>
          <span className={sc('cp-usage-label')}>剩余</span>
          <span className={sc(`cp-usage-value ${remainingSeverity(first.remaining, total, first.isValid === false)}`)}>
            {first.remaining.toFixed(2)}
          </span>
        </span>
      ) : null}
      {first.unit ? <span className={sc('cp-usage-reset')}>{first.unit}</span> : null}
      {first.extra ? (
        <span className={sc('cp-usage-extra')} title={first.extra}>
          {first.extra}
        </span>
      ) : null}
      <span className={sc('cp-usage-tail')}>
        <span className={sc('cp-usage-time')}>{timeAgo(lastQueriedAt, now)}</span>
        {refresh}
      </span>
    </div>
  )
}
