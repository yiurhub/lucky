// Trend chart — recharts AreaChart, 1:1 cc-switch UsageTrendChart: four
// stacked areas (input / output / cacheWrite / cacheRead) on the left tokens
// axis + a dashed cost line on the right axis, fixed 350px plot height,
// width adaptive via ResponsiveContainer (zero resize plumbing — the old
// debounced-resize hook is gone). Data from /trends via react-query; the
// series data is a stable reference (query cache) so recharts only re-renders
// the path geometry on data/theme change.
import { useMemo } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useUsageTrends } from './query'
import { fmtCost, fmtInt, type TrendRange } from './shared'
import { useChartTheme } from './chart-theme'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

// Stable object so recharts tick re-renders stay cheap (not a per-render literal).
const AXIS_TICK = { fill: 'var(--lucky-alias-label-tertiary)', fontSize: 12 }

/** The props recharts hands a tooltip content element. recharts exports no
 *  name for them, so only the fields read here are restated. */
interface TrendTooltipProps {
  active?: boolean
  label?: string | number
  payload?: Array<{ dataKey?: string; name?: string; value?: number; color?: string }>
}

export function TrendChart({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const t = useT(NS)
  const theme = useChartTheme()
  const { data, error } = useUsageTrends(range, session)
  const loadError = error ? localizedError(error) : null
  const points = useMemo(() => data ?? [], [data])

  const colors = {
    input: theme.accent,
    output: theme.ok,
    cacheWrite: theme.warning,
    cacheRead: theme.danger,
    cost: theme.textMuted,
  }

  const CustomTooltip = ({ active, payload, label }: TrendTooltipProps) => {
    if (!active || !payload?.length) return null
    return (
      <div className={sc('usage-trend-tip')}>
        <p className={sc('usage-trend-tip-label')}>{label}</p>
        {payload.map(entry => (
          <div key={entry.dataKey} className={sc('usage-trend-tip-row')} style={{ color: entry.color }}>
            <i style={{ background: entry.color }} aria-hidden />
            <span>{entry.name}:</span>
            <b>{entry.dataKey === 'cost' ? fmtCost(entry.value ?? 0) : fmtInt(entry.value ?? 0)}</b>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className={sc('usage-chart-card')}>
      <div className={sc('usage-chart-card-head')}>
        <span className={sc('usage-chart-card-title')}>{t('trend.title')}</span>
        <span className={sc('usage-chart-card-subtitle')}>{t('trend.subtitle')}</span>
      </div>
      {loadError ? (
        <EmptyState variant="error" title={t('common.loadFailed')} hint={loadError} />
      ) : !data ? (
        <div className={sc('usage-chart-plot')}>
          <Skeleton style={{ width: '100%', height: '100%' }} />
        </div>
      ) : points.length === 0 ? (
        <div className={sc('usage-empty')}>{t('common.noDataShort')}</div>
      ) : (
        <div className={sc('usage-chart-plot')}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
              <defs>
                {(['input', 'output', 'cacheWrite', 'cacheRead'] as const).map(k => (
                  <linearGradient key={k} id={`tg-${k}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={colors[k]} stopOpacity={0.2} />
                    <stop offset="95%" stopColor={colors[k]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--lucky-alias-border-l2)" opacity={0.4} />
              <XAxis
                dataKey="date"
                axisLine={false}
                tickLine={false}
                tick={AXIS_TICK}
                dy={10}
                tickFormatter={(v: string) => {
                  const [, m, d] = v.split(/[-T:]/)
                  return `${Number(m)}/${Number(d)}`
                }}
              />
              <YAxis
                yAxisId="tokens"
                axisLine={false}
                tickLine={false}
                tick={AXIS_TICK}
                tickFormatter={(v: number) => `${Math.round(v / 1000)}k`}
              />
              <YAxis
                yAxisId="cost"
                orientation="right"
                axisLine={false}
                tickLine={false}
                tick={AXIS_TICK}
                tickFormatter={(v: number) => `$${v}`}
              />
              <Tooltip content={<CustomTooltip />} />
              <Legend wrapperStyle={{ fontSize: 12, color: theme.textDim }} />
              <Area
                yAxisId="tokens"
                type="monotone"
                dataKey="input"
                name={t('trend.input')}
                stroke={colors.input}
                fill="url(#tg-input)"
                strokeWidth={2}
              />
              <Area
                yAxisId="tokens"
                type="monotone"
                dataKey="output"
                name={t('data.output')}
                stroke={colors.output}
                fill="url(#tg-output)"
                strokeWidth={2}
              />
              <Area
                yAxisId="tokens"
                type="monotone"
                dataKey="cacheWrite"
                name={t('stat.cacheWrite')}
                stroke={colors.cacheWrite}
                fill="url(#tg-cacheWrite)"
                strokeWidth={2}
              />
              <Area
                yAxisId="tokens"
                type="monotone"
                dataKey="cacheRead"
                name={t('trend.cacheRead')}
                stroke={colors.cacheRead}
                fill="url(#tg-cacheRead)"
                strokeWidth={2}
              />
              <Area
                yAxisId="cost"
                type="monotone"
                dataKey="cost"
                name={t('data.cost')}
                stroke={colors.cost}
                fill="none"
                strokeWidth={2}
                strokeDasharray="4 4"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  )
}
