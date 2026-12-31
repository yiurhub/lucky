// 5-month calendar heatmap, tokens-based — GitHub-contributions style pure
// CSS grid (no SVG, no resize observer, no chart lib): columns = weeks
// (HEATMAP_FULL_WEEKS full weeks + the current week), rows = Mon..Sun, left
// label column, month strip on top, low→high legend at the bottom. Cells are
// aspect-ratio 1 squares coloured by a 5-stop accent ramp; hover tooltip is
// the zero-cost `title` attribute. Always the all-sessions aggregate over a
// week-aligned window — fetches its own aggregate independent of the panel
// range. Everything scales with the container via `1fr` grid columns.
import { useEffect, useMemo, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { createPortal } from 'react-dom'
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import {
  fmtTokens,
  hexToRgba,
  HEATMAP_DAYS,
  HEATMAP_FULL_WEEKS,
  type DailyBucket,
  type UsageAggregate,
} from './shared'
import { useChartTheme } from './chart-theme'
import { usageAggregate } from '@lucky/client-runtime/apis/usage.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

const WEEKDAY_KEYS = ['weekday.mon', 'weekday.tue', 'weekday.wed', 'weekday.thu', 'weekday.fri', 'weekday.sat', 'weekday.sun']

interface HeatCell {
  key: string
  /** M/D date label for the tooltip. */
  label: string
  tokens: number
  hitPct: number
  week: number
  dayRow: number
  color: string
}

interface HeatTip {
  x: number
  y: number
  label: string
  tokens: number
  hitPct: number
}

export function Heatmap(): React.JSX.Element {
  const t = useT(NS)
  const [data, setData] = useState<UsageAggregate | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    void usageAggregate({ days: HEATMAP_DAYS })
      .then((r) => {
        if (cancelled) return
        // The IPC read path resolves null on backend failure — leaving `data`
        // null would park the card on its skeleton forever.
        if (!r) {
          setLoadError(t('error.backendUnreachable'))
          setData(null)
          return
        }
        setData(r)
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoadError(localizedError(e))
          setData(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <div className={sc('usage-chart-card')}>
      <div className={sc('usage-chart-card-head')}>
        <span className={sc('usage-chart-card-title')}>{t('heatmap.title')}</span>
        <span className={sc('usage-chart-card-subtitle')}>{t('heatmap.subtitle')}</span>
      </div>
      {loadError ? (
        <EmptyState variant="error" title={t('common.loadFailed')} hint={loadError} />
      ) : !data ? (
        <div className={sc('usage-heatmap')}>
          <Skeleton style={{ width: '100%', height: '100%' }} />
        </div>
      ) : (
        <HeatmapGrid daily={data.all.daily} />
      )}
    </div>
  )
}

function HeatmapGrid({ daily }: { daily: DailyBucket[] }): React.JSX.Element {
  const t = useT(NS)
  const theme = useChartTheme()
  // Hover tooltip — follows the hovered cell, styled like the chart tooltips
  // (usage-trend-tip, cc-switch CustomTooltip 观感). pointer-events none so it
  // never blocks; flips left/up near the window edge so it isn't clipped.
  const [tip, setTip] = useState<HeatTip | null>(null)

  // Density ramp from the theme accent — 5 stops, empty → full.
  const ramp = useMemo(
    () => [0.08, 0.28, 0.52, 0.76, 1].map(a => (a >= 1 ? theme.accent : hexToRgba(theme.accent, a))),
    [theme.accent],
  )

  const { cells, months } = useMemo(() => buildHeatmap(daily, ramp), [daily, ramp])

  return (
    <div className={sc('usage-heatmap')}>
      <div className={sc('usage-heat-months')}>
        {months.map(m => (
          <span key={m.week} style={{ gridColumn: m.week + 2 }}>
            {t('heatmap.month', { month: m.month })}
          </span>
        ))}
      </div>
      <div className={sc('usage-heat-grid')} onMouseLeave={() => { setTip(null) }}>
        {WEEKDAY_KEYS.map((w, i) => (
          <span key={w} className={sc('usage-heat-day')} style={{ gridColumn: 1, gridRow: i + 1 }}>
            {t(w)}
          </span>
        ))}
        {cells.map(c => (
          <div
            key={c.key}
            className={sc('usage-heat-cell')}
            style={{ gridColumn: c.week + 2, gridRow: c.dayRow + 1, background: c.color }}
            onMouseEnter={(e) => {
              setTip({ x: e.clientX, y: e.clientY, label: c.label, tokens: c.tokens, hitPct: c.hitPct }) }
            }
          />
        ))}
      </div>
      {tip &&
        createPortal(
          <div
            className={sc('usage-trend-tip')}
            style={(() => {
              // 靠近右/下边缘时翻转到光标左/上方，避免超出窗口被裁掉。
              const flipX = tip.x > window.innerWidth - 240
              const flipY = tip.y > window.innerHeight - 140
              return {
                position: 'fixed',
                left: tip.x + (flipX ? -12 : 12),
                top: tip.y + (flipY ? -12 : 12),
                transform: `${flipX ? 'translateX(-100%)' : ''}${flipY ? ' translateY(-100%)' : ''}`,
                pointerEvents: 'none',
                zIndex: 1000,
              }
            })()}
          >
            <p className={sc('usage-trend-tip-label')}>{tip.label}</p>
            <div className={sc('usage-trend-tip-row')}>
              <i style={{ background: theme.accent }} aria-hidden />
              <span>{t('heatmap.calls')}</span>
              <b>{fmtTokens(tip.tokens)}</b>
            </div>
            <div className={sc('usage-trend-tip-row')}>
              <i style={{ background: theme.ok }} aria-hidden />
              <span>{t('heatmap.hit')}</span>
              <b>{tip.hitPct.toFixed(1)}%</b>
            </div>
          </div>,
          document.body,
        )}
      <div className={sc('usage-heat-legend')}>
        <span>{t('heatmap.legendLow')}</span>
        {ramp.map(c => (
          <i key={c} style={{ background: c }} />
        ))}
        <span>{t('heatmap.legendHigh')}</span>
      </div>
    </div>
  )
}

/** Build the week-aligned cell grid (columns = weeks, rows = Mon..Sun) plus
 *  the month strip (labels sit above the 1st of each in-range month, capped
 *  to the last 5). Token→level is a linear 4-step quantisation of the ramp,
 *  empty days get the faintest stop. */
function buildHeatmap(
  daily: DailyBucket[],
  ramp: string[],
): {
  cells: HeatCell[]
  months: { month: number; week: number }[]
} {
  const today = new Date()
  const daysSinceMonday = (today.getDay() + 6) % 7
  const thisMonday = new Date(today)
  thisMonday.setDate(thisMonday.getDate() - daysSinceMonday)
  const startDate = new Date(thisMonday)
  startDate.setDate(startDate.getDate() - HEATMAP_FULL_WEEKS * 7)
  const fmtDate = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const bucketByDate = new Map(daily.map(d => [d.date, d]))
  const max = Math.max(1, ...daily.map(d => d.tokens))

  const cells: HeatCell[] = []
  const months: { month: number; week: number }[] = []
  let dayCount = 0
  for (let t = startDate.getTime(); t <= today.getTime(); t += 86_400_000) {
    const d = new Date(t)
    const date = fmtDate(d)
    const week = Math.floor(dayCount / 7)
    const dayRow = (d.getDay() + 6) % 7 // 0 = Mon .. 6 = Sun
    const bucket = bucketByDate.get(date)
    const tokens = bucket?.tokens ?? 0
    const level = tokens <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((tokens / max) * 4)))
    const cacheRead = bucket?.cacheRead ?? 0
    const hitPct = tokens > 0 ? (cacheRead / tokens) * 100 : 0
    cells.push({
      key: date,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      tokens,
      hitPct,
      week,
      dayRow,
      color: ramp[level],
    })
    if (d.getDate() === 1) months.push({ month: d.getMonth() + 1, week })
    dayCount++
  }
  return { cells, months: months.length > 5 ? months.slice(-5) : months }
}
