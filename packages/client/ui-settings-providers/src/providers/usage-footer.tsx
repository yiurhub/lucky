// Provider-row usage readout — rendered from the provider source's extracted
// display vocabulary and cc-switch's tier/row shapes. A token-plan row renders
// the tier badges; every other template renders the script's rows in
// cc-switch's `[planName] used / remaining / extra` form.

import { useEffect, useRef, useState } from 'react'
import type { UsageScript } from '@lucky/settings'
import type { UsageData } from '@lucky/api-types'
import { Icon } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-providers/providers-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import { fillTemplate, useProviderUsage, useUsageConfig } from './usage-query'

const sc = makeScoped(css)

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

/** Reset countdown in cc-switch's compact form: `XdHHh` past a day, `XhMMm`
 *  past an hour, else minutes. Null once the window has already reset. */
export function countdownStr(resetsAt: string | null): string | null {
  if (!resetsAt) return null
  const diffMs = new Date(resetsAt).getTime() - Date.now()
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null
  const hours = Math.floor(diffMs / 3_600_000)
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000)
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (hours > 24) return `${Math.floor(hours / 24)}d${pad(hours % 24)}h`
  if (hours > 0) return `${hours}h${pad(minutes)}m`
  return `${minutes}m`
}

/** Utilization tone at cc-switch's thresholds (remaining ≤ 0 danger, < 20
 *  warning). */
function severity(utilization: number): string {
  const left = Math.max(0, Math.round(100 - utilization))
  if (left <= 0) return 'is-critical'
  if (left < 20) return 'is-warn'
  return 'is-ok'
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function formatWithUnit(value: number, unit: string | null | undefined): string {
  if (unit === '%') return `${formatNumber(value)}%`
  return unit ? `${formatNumber(value)} ${unit}` : formatNumber(value)
}

/** cc-switch's generic row text: `[planName] used / remaining / extra`, or
 *  the invalid message when the row marks the plan expired. */
function genericRowText(row: UsageData, t: (key: string) => string): string {
  const prefix = row.planName ? `[${row.planName}] ` : ''
  if (row.isValid === false) return `${prefix}${row.invalidMessage || t('usage.invalid')}`
  let used: string | null = null
  if (typeof row.used === 'number' && Number.isFinite(row.used)) {
    if (typeof row.total === 'number' && row.total > 0) {
      used = row.unit === '%' && row.total === 100
        ? `${t('usage.used')} ${formatWithUnit(row.used, '%')}`
        : `${t('usage.used')} ${formatNumber((row.used / row.total) * 100)}%`
    } else {
      used = `${t('usage.used')} ${formatWithUnit(row.used, row.unit)}`
    }
  }
  const remaining = typeof row.remaining === 'number' && Number.isFinite(row.remaining)
    ? `${t('usage.remaining')} ${formatWithUnit(row.remaining, row.unit)}`
    : null
  const parts = [used, remaining, row.extra || null].filter((part): part is string => part !== null)
  return `${prefix}${parts.join(' / ') || t('usage.invalid')}`
}

function timeAgo(at: number | null, now: number, t: (key: string) => string): string | null {
  if (!at) return null
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 60) return t('usage.justNow')
  if (seconds < 3_600) return fillTemplate(t('usage.minutesAgo'), { count: String(Math.floor(seconds / 60)) })
  if (seconds < 86_400) return fillTemplate(t('usage.hoursAgo'), { count: String(Math.floor(seconds / 3_600)) })
  return fillTemplate(t('usage.daysAgo'), { count: String(Math.floor(seconds / 86_400)) })
}

function TierBadge({ tier, label, t }: { tier: Tier; label: string; t: (key: string) => string }): React.JSX.Element {
  const left = Math.max(0, Math.round(100 - tier.utilization))
  const labelSp = /[A-Za-z0-9]$/.test(label) ? `${label} ` : label
  const text = left <= 0
    ? fillTemplate(t('quota.tierUsedUp'), { labelSp })
    : fillTemplate(t('quota.tierLeft'), { labelSp, value: String(left) })
  const countdown = countdownStr(tier.resetsAt)
  const usedUsd = tier.usedValueUsd
  const maxUsd = tier.maxValueUsd
  return (
    <span className={sc('cp-usage-tier')} title={text}>
      <span className={sc(`cp-usage-value ${severity(tier.utilization)}`)}>{text}</span>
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
  const config = useUsageConfig()
  const t = useT(NS)
  const s = (key: string): string => config?.strings[key] ?? key
  const { usage, loading, isError, lastQueriedAt, refetch } = useProviderUsage(providerId, {
    enabled: enabled && config !== undefined,
    // The configured auto-query cadence (cc-switch autoQueryInterval, minutes)
    // belongs to the default provider alone.
    autoQueryInterval: isDefault ? (script.autoQueryInterval ?? 0) : 0,
  })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!lastQueriedAt) return
    setNow(Date.now())
    let timer = 0
    const schedule = (): void => {
      // The age and reset labels are minute-granular: wake just past the next
      // boundary instead of ticking on a fixed interval.
      const delay = 60_000 - (Date.now() % 60_000) + 50
      timer = window.setTimeout(() => {
        setNow(Date.now())
        schedule()
      }, delay)
    }
    schedule()
    return () => { window.clearTimeout(timer) }
  }, [lastQueriedAt])

  if (!script.enabled) return null
  if (config === undefined) {
    return (
      <div className={sc('cp-usage')}>
        <span className={sc('cp-usage-state is-failed')}>
          <Icon name="alert-triangle" size={11} /> {t('usage.configMissing')}
        </span>
      </div>
    )
  }
  if (!usage && !isError) return null

  const refresh = (
    <button
      type="button"
      className={sc(`cp-usage-refresh${loading ? ' is-busy' : ''}`)}
      onClick={(e) => {
        e.stopPropagation()
        refetch()
      }}
      disabled={loading}
      title={s('usage.refreshUsage')}
      aria-label={`${providerId} · ${s('usage.refreshUsage')}`}
    >
      <Icon name="refresh" size={12} />
    </button>
  )

  if (!usage || !usage.success) {
    const message = usage?.error ?? s('usage.queryFailed')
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
  const ago = timeAgo(lastQueriedAt, now, s)

  if (
    config.codingPlanTemplate !== undefined
    && script.templateType === config.codingPlanTemplate
    && rows.every(row => row.unit === '%')
  ) {
    const tiers = rows.map(toTier)
    const planLabel = tiers[0]?.planLabel
    return (
      <div className={sc('cp-usage')}>
        <div className={sc('cp-usage-tiers')}>
          {planLabel ? <span className={sc('cp-usage-plan')}>{planLabel}</span> : null}
          {tiers.map((tier, i) => (
            <TierBadge
              key={`${tier.name}-${i}`}
              tier={tier}
              label={config.tierLabels[tier.name] ?? tier.name}
              t={s}
            />
          ))}
        </div>
        <span className={sc('cp-usage-tail')}>
          {ago ? <span className={sc('cp-usage-time')}>{ago}</span> : null}
          {refresh}
        </span>
      </div>
    )
  }

  return (
    <div className={sc('cp-usage')}>
      {rows.map((row, i) => {
        const text = genericRowText(row, s)
        const invalid = row.isValid === false
        return (
          <span key={`${row.planName ?? ''}-${i}`} className={sc('cp-usage-tier')} title={text}>
            <span className={sc(invalid ? 'cp-usage-state is-failed' : 'cp-usage-plain')}>{text}</span>
          </span>
        )
      })}
      <span className={sc('cp-usage-tail')}>
        {ago ? <span className={sc('cp-usage-time')}>{ago}</span> : null}
        {refresh}
      </span>
    </div>
  )
}
