// Usage panel — cc-switch UsageDashboard parity: page header (title + subtitle
// + filter row) then a space-y-8 (32px) column: hero, trend chart, the
// bar+heatmap row, capsule tabs + stats tables. Charts are recharts /
// CSS-grid (fixed 350px plots, width adaptive via ResponsiveContainer — zero
// resize plumbing). Data via react-query (aggregate for hero/bar, dedicated
// endpoints for trend + tables); the WS event bridge invalidates on new rows.
import { useEffect, useMemo, useState } from 'react'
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

const m = makeScoped(css)

const TAB_ITEMS: { value: string; label: string }[] = [
  { value: 'logs', label: '请求日志' },
  { value: 'providers', label: 'Provider 统计' },
  { value: 'models', label: '模型统计' },
]

export function UsagePanel(): React.JSX.Element {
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
  const loadError = error instanceof Error ? error.message : null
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

  const sessionOptions = useMemo(() => {
    const seen = new Set<string>()
    const opts: { value: string; label: string }[] = [{ value: 'all', label: '所有 session' }]
    for (const s of sessionList) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      // Orphan threads are sessions deleted after their usage was written —
      // usage survives, so keep them selectable with a marker.
      opts.push({ value: s.id, label: s.deleted ? `${s.id}（已删除）` : s.id })
    }
    return opts
  }, [sessionList])

  return (
    <div className={m('usage-panel')}>
      <div className={m('usage-page-head')}>
        <div className={m('usage-page-titleblock')}>
          <h2 className={m('usage-page-title')}>用量</h2>
          <p className={m('usage-page-sub')}>tokens · 缓存命中 · cost</p>
        </div>
        <div className={m('usage-filter-row')}>
          {/* 范围 — 与底部 tabs 同一胶囊组件/样式（rounded track + active 高亮 pill） */}
          <div className={m('usage-tabs-capsule')} role="tablist" aria-label="时间范围">
            {TREND_TABS.map(t => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={range === t.value}
                className={m(`usage-tabs-trigger${range === t.value ? ' is-active' : ''}`)}
                onClick={() => { setRange(t.value) }}
              >
                {t.label}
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
          <div className={m('usage-tabs-capsule')} role="tablist" aria-label="用量明细">
            {TAB_ITEMS.map(t => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                className={m(`usage-tabs-trigger${tab === t.value ? ' is-active' : ''}`)}
                onClick={() => { setTab(t.value) }}
              >
                {t.label}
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
