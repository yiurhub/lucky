// Token 构成 — recharts stacked bar: 输入·命中(cacheRead) / 输入·未命中(fresh
// input) / 缓存写入(cacheWrite) / 输出(output), bottom→top, mono-accent shades.
// Total bar = that day's tokens. Plot fills the card (flex) — width/height
// adapt via ResponsiveContainer (cc-switch perf model). Reads the shared
// aggregate handle — no fetch of its own.
import { useMemo } from 'react'
import {
  Bar,
  BarChart as ReBarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import type { TooltipContentProps } from 'recharts'
import { fmtTokens, hexToRgba, type UsageFetchHandle } from './shared'
import { useChartTheme } from './chart-theme'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const sc = makeScoped(css)

const AXIS_TICK = { fill: 'var(--lucky-alias-label-tertiary)', fontSize: 12 }

/** The props recharts renders a tooltip cursor element with: a bar chart
 *  passes the category band (x/y/width/height), an area chart its points.
 *  recharts declares this shape internally and exports no name for it, so it
 *  is restated here — narrowed to the fields the line reads. */
interface AxisCursorProps {
  x?: number
  y?: number
  width?: number
  height?: number
  points?: { x?: number; y?: number }[]
  color?: string
}

/** Tooltip 的 axis 光标 — 实线竖线（ECharts axisPointer line 观感）。Bar 图
 *  recharts 传 x/y/width/height（分类带），顺带兼容 Area 的 points 形式。 */
function AxisLineCursor({ x, y, width, height, points, color }: AxisCursorProps) {
  if (Array.isArray(points) && points.length >= 2) {
    const p0 = points[0]
    const p1 = points[1]
    if (p0.x != null && p1.x != null) {
      return <line x1={p0.x} y1={p0.y ?? p1.y} x2={p0.x} y2={p1.y ?? p0.y} stroke={color} strokeWidth={1} />
    }
  }
  if (x == null || y == null || width == null || height == null) return null
  const cx = x + width / 2
  return <line x1={cx} y1={y} x2={cx} y2={y + height} stroke={color} strokeWidth={1} />
}

export function BarChart({ handle }: { handle: UsageFetchHandle }): React.JSX.Element {
  const t = useT(NS)
  const { block, loadError } = handle
  const theme = useChartTheme()

  const data = useMemo(
    () =>
      (block?.daily ?? []).map(d => ({
        date: d.date,
        hit: d.cacheRead,
        miss: d.inputTokens,
        write: d.cacheWrite,
        out: d.outputTokens,
      })),
    [block],
  )

  const shades = useMemo(
    () => ({
      hit: hexToRgba(theme.accent, 0.22),
      write: hexToRgba(theme.accent, 0.42),
      miss: hexToRgba(theme.accent, 0.62),
      out: hexToRgba(theme.accent, 0.95),
    }),
    [theme.accent],
  )

  // tooltip 行的文字色：bar 系列 fill 是低透明度 shade，直接继承会透明；
  // 改用 mini-stats 同款不透明色（hit/ok、miss/warning、write/accent、out/muted）。
  const tooltipColor: Record<string, string> = {
    hit: theme.ok,
    miss: theme.warning,
    write: theme.accent,
    out: theme.textMuted,
  }

  // 灰色实线竖线，与 Tokens 趋势（recharts 默认 cursor stroke #ccc）一致。
  const cursor = useMemo(() => <AxisLineCursor color="#ccc" />, [])

  // recharts clones the content element and injects these props, so the element
  // is written with none — hence the partial.
  const CustomTooltip = ({ active, payload, label }: Partial<TooltipContentProps<number, string>>) => {
    if (active !== true || payload === undefined || payload.length === 0) return null
    const [, m, d] = String(label).split('-')
    const md = `${Number(m)}/${Number(d)}`
    const row = block?.daily.find(x => x.date === label)
    return (
      <div className={sc('usage-trend-tip')}>
        <p className={sc('usage-trend-tip-label')}>{md}</p>
        {payload.map((entry) => {
          const key = String(entry.dataKey ?? '')
          const color = tooltipColor[key] ?? 'var(--lucky-alias-label-primary)'
          return (
            <div key={key} className={sc('usage-trend-tip-row')} style={{ color }}>
              <i style={{ background: color }} aria-hidden />
              <span>{entry.name}:</span>
              <b>{fmtTokens(Number(entry.value))}</b>
            </div>
          )
        })}
        {row != null && (
          <div className={sc('usage-trend-tip-row')} style={{ opacity: 0.7 }}>
            <span>{t('bar.total')}</span>
            <b>{fmtTokens(row.tokens)}</b>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={sc('usage-chart-card')}>
      <div className={sc('usage-chart-card-head')}>
        <span className={sc('usage-chart-card-title')}>{t('bar.title')}</span>
        <span className={sc('usage-chart-card-subtitle')}>{t('bar.subtitle')}</span>
      </div>
      {loadError ? (
        <EmptyState variant="error" title={t('common.loadFailed')} hint={loadError} />
      ) : !block ? (
        <div className={sc('usage-chart-plot')}>
          <Skeleton style={{ width: '100%', height: '100%' }} />
        </div>
      ) : data.length === 0 ? (
        <div className={sc('usage-empty')}>{t('common.noDataShort')}</div>
      ) : (
        <div className={sc('usage-chart-plot')}>
          <ResponsiveContainer width="100%" height="100%">
            <ReBarChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }} barCategoryGap="30%">
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--lucky-alias-border-l2)" opacity={0.4} />
              <XAxis
                dataKey="date"
                axisLine={false}
                tickLine={false}
                tick={AXIS_TICK}
                dy={10}
                tickFormatter={(v: string) => {
                  const [, m, d] = v.split('-')
                  return `${Number(m)}/${Number(d)}`
                }}
              />
              <YAxis axisLine={false} tickLine={false} tick={AXIS_TICK} tickFormatter={(v: number) => fmtTokens(v)} />
              <Tooltip cursor={cursor} content={<CustomTooltip />} />
              <Legend wrapperStyle={{ fontSize: 12, color: theme.textDim }} />
              <Bar dataKey="out" name={t('data.output')} stackId="t" fill={shades.out} />
              <Bar dataKey="miss" name={t('stat.inputMiss')} stackId="t" fill={shades.miss} />
              <Bar dataKey="hit" name={t('stat.inputHit')} stackId="t" fill={shades.hit} />
              <Bar dataKey="write" name={t('stat.cacheWrite')} stackId="t" fill={shades.write} />
            </ReBarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  )
}
