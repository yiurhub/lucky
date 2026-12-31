// Usage panel — cc-switch UsageDashboard parity: page header (title + subtitle
// + filter row) then a space-y-8 (32px) column: hero, trend chart, the
// bar+heatmap row, capsule tabs + stats tables. Charts are recharts /
// CSS-grid (fixed 350px plots, width adaptive via ResponsiveContainer — zero
// resize plumbing). Data via react-query (aggregate for hero/bar, dedicated
// endpoints for trend + tables); the WS event bridge invalidates on new rows.
import { useEffect, useMemo, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { Dropdown } from '@lucky/ui-primitives'
import { useUsageAggregate, useUsageEventBridge } from './usage/query'
import { UsageHero } from './usage/kpis'
import { TrendChart } from './usage/trend-chart'
import { BarChart } from './usage/bar-chart'
import { Heatmap } from './usage/heatmap'
import { RequestLogTable } from './usage/request-log-table'
import { ProviderStatsTable } from './usage/provider-stats-table'
import { ModelStatsTable } from './usage/model-stats-table'
import { TREND_TABS, type TrendRange, type UsageBlock, type UsageFetchHandle } from './usage/shared'
import css from './usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { listSessions } from '@lucky/client-runtime/apis/sessions.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './usage/locales.js'

const m = makeScoped(css)

const TAB_ITEMS: { value: string; labelKey: string }[] = [
  { value: 'logs', labelKey: 'panel.tab.logs' },
  { value: 'providers', labelKey: 'panel.tab.providers' },
  { value: 'models', labelKey: 'panel.tab.models' },
]

export function UsagePanel(): React.JSX.Element {
  const t = useT(NS)
  const [range, setRange] = useState<TrendRange>('7')
  const [scope, setScope] = useState<string>('all')
  const [tab, setTab] = useState<string>('logs')
  const [sessions, setSessions] = useState<{ id: string; deleted?: boolean }[]>([])
  useUsageEventBridge()

  // Session dropdown options — live sessions fetched once on mount, orphan
  // threads (deleted sessions with surviving usage) merged from bySession.
  useEffect(() => {
    let cancelled = false
    void listSessions({ stats: false })
      .then((s) => {
        if (!cancelled) setSessions(s.map(x => ({ id: x.id })))
      })
      .catch(() => {
        if (!cancelled) setSessions([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Aggregate is always fetched with scope='all' so the Session dropdown can
  // list every thread (live + orphan/deleted) regardless of the selected
  // scope; the displayed block is derived locally by filtering bySession.
  const { data, error } = useUsageAggregate(range, 'all')
  const aggregate = data ?? null
  const loadError = error ? localizedError(error) : null
  const block: UsageBlock | null = aggregate
    ? scope === 'all'
      ? aggregate.all
      : (aggregate.bySession.find(s => s.id === scope) ?? aggregate.all)
    : null
  const handle: UsageFetchHandle = { block, loadError }
  const effectiveSession = scope === 'all' ? undefined : scope

  const sessionList = useMemo(() => {
    const live = new Set(sessions.map(s => s.id))
    const orphans = (aggregate?.bySession ?? [])
      .map(b => b.id)
      .filter(id => !live.has(id) && id !== 'all')
      .map(id => ({ id, deleted: true as const }))
    return [...sessions, ...orphans]
  }, [sessions, aggregate])

  const seenSessions = new Set<string>()
  const sessionOptions: { value: string; label: string }[] = [{ value: 'all', label: t('session.all') }]
  for (const s of sessionList) {
    if (seenSessions.has(s.id)) continue
    seenSessions.add(s.id)
    // Orphan threads are sessions deleted after their usage was written —
    // usage survives, so keep them selectable with a marker.
    sessionOptions.push({ value: s.id, label: s.deleted ? t('session.deleted', { id: s.id }) : s.id })
  }

  return (
    <div className={m('usage-panel')}>
      <div className={m('usage-page-head')}>
        <div className={m('usage-page-titleblock')}>
          <h2 className={m('usage-page-title')}>{t('panel.title')}</h2>
          <p className={m('usage-page-sub')}>{t('panel.subtitle')}</p>
        </div>
        <div className={m('usage-filter-row')}>
          {/* 范围 — 与底部 tabs 同一胶囊组件/样式（rounded track + active 高亮 pill） */}
          <div className={m('usage-tabs-capsule')} role="tablist" aria-label={t('panel.rangeAria')}>
            {TREND_TABS.map(item => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={range === item.value}
                className={m(`usage-tabs-trigger${range === item.value ? ' is-active' : ''}`)}
                onClick={() => { setRange(item.value) }}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
          <div className={m('usage-session-drop')}>
            <Dropdown value={scope} onValueChange={setScope} items={sessionOptions} align="end" />
          </div>
        </div>
      </div>

      <UsageHero handle={handle} />
      <TrendChart range={range} session={effectiveSession} />
      <div className={m('usage-charts-row')}>
        <BarChart handle={handle} />
        <Heatmap />
      </div>
      <div className={m('usage-tabs-block')}>
        <div className={m('usage-tabs')}>
          {/* cc-switch 胶囊切换：rounded track + active 高亮 pill */}
          <div className={m('usage-tabs-capsule')} role="tablist" aria-label={t('panel.detailsAria')}>
            {TAB_ITEMS.map(item => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={tab === item.value}
                className={m(`usage-tabs-trigger${tab === item.value ? ' is-active' : ''}`)}
                onClick={() => { setTab(item.value) }}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
        </div>
        {tab === 'logs' && <RequestLogTable range={range} session={effectiveSession} />}
        {tab === 'providers' && <ProviderStatsTable range={range} session={effectiveSession} />}
        {tab === 'models' && <ModelStatsTable range={range} session={effectiveSession} />}
      </div>
    </div>
  )
}
