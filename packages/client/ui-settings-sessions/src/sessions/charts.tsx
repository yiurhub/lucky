// Session card charts — dsh trajectory-kind distribution + circular usage ring.
// SVG-only (no chart library). Pulled out of sessions-panel so the
// card and the timeline can reference the same visualisations.

import type { SessionStats, TrajectoryKind } from '@lucky/contracts/types.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-sessions/sessions-panel.module.css'
import { NS, t } from '@lucky/ui-settings-sessions/locales.js'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import type { ContextOccupancy } from './context-occupancy'

const m = makeScoped(css)

/** Ring geometry, dsh's `ContextMeter` constants verbatim. */
const RADIUS = 5.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/** dsh's trajectory kinds in dsh's own record order (`TrajectoryCellKind`). */
const KINDS: TrajectoryKind[] = ['system', 'user', 'context', 'compacted', 'message', 'tool', 'subtool']

/** dsh's kind labels — the `kind.*` strings of the trajectory dictionary, the
 *  same text its record tags carry. */
const KIND_LABEL: Record<TrajectoryKind, string> = {
  get system() { return t('kind.system') },
  get user() { return t('kind.user') },
  get context() { return t('kind.context') },
  get compacted() { return t('kind.compacted') },
  get message() { return t('kind.message') },
  get tool() { return t('kind.tool') },
  get subtool() { return t('kind.subtool') },
}

/** dsh's trajectory-kind distribution — one proportional segment per kind over
 *  a legend of dsh's own record tags (label + count). Colours are the tag
 *  token pairs of dsh's trajectory table, so light/dark follow the theme.
 *  An empty session keeps the track and the legend, with zero counts. */
export function KindBars({ stats }: { stats: Pick<SessionStats, 'byKind'> | null }): React.JSX.Element {
  const t = useT(NS)
  if (stats === null) {
    return (
      <div className={m('kind-bars')} role="img" aria-label={t('chart.loading')} aria-busy="true">
        <div className={m('kind-bar')}>
          <Skeleton height={8} width="100%" radius={4} />
        </div>
        <div className={m('kind-chips')}>
          {[52, 44, 46, 44, 44, 40, 44].map((width, i) => (
            <Skeleton key={i} height={19} width={width} radius={4} delay={i * 30} />
          ))}
        </div>
      </div>
    )
  }
  const byKind = stats.byKind
  const count = (kind: TrajectoryKind): number => byKind[kind]
  const total = KINDS.reduce((sum, kind) => sum + count(kind), 0)
  const aria =
    total === 0
      ? t('chart.noMessages')
      : t('chart.distribution', { parts: KINDS.map(kind => `${KIND_LABEL[kind]} ${count(kind)}`).join(' / ') })
  return (
    <div className={m('kind-bars')} role="img" aria-label={aria}>
      <div className={m('kind-bar')}>
        {KINDS.filter(kind => count(kind) > 0).map(kind => (
          <span
            key={kind}
            className={m(`kind-bar-seg kind-${kind}`)}
            style={{ flexGrow: count(kind) }}
            title={`${KIND_LABEL[kind]}: ${count(kind)}`}
          />
        ))}
      </div>
      <div className={m('kind-chips')}>
        {KINDS.map(kind => (
          <span key={kind} className={m(`kind-chip kind-${kind}`)} title={`${KIND_LABEL[kind]}: ${count(kind)}`}>
            {KIND_LABEL[kind]}
            <span className={m('kind-chip-count')}>{count(kind)}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

/** SVG ring following dsh's `ContextMeter`
 *  (`@deepseek-ai/dsh-client-ui-conversation`, skeleton/ContextMeter.tsx):
 *  same 14-unit viewBox, `RADIUS = 5.5`, 2px stroke, round cap, and the same
 *  `--lucky-alias-border-l3` track / `--lucky-alias-label-tertiary` fill pair —
 *  dsh's meter has no colour thresholds, so the arc never changes hue.
 *
 *  The rendered size stays a card layout value (`--lucky-chart-ring-size`, a
 *  straight scale of the 14-unit system) rather than dsh's composer-sized
 *  14px. The percentage is drawn as a sibling element, not inside the SVG,
 *  so the ring itself stays free of text at any scale.
 *
 *  Renders nothing until dsh reports both pressure and a route capacity —
 *  dsh's own `if (context === null) return null`. */
export function UsageRing({ occupancy, loading = false }: {
  occupancy: ContextOccupancy | null
  loading?: boolean
}): React.JSX.Element | null {
  const tc = useT(NS)
  if (loading) {
    return (
      <div className={m('usage-ring')} role="img" aria-label={tc('chart.contextLoading')} aria-busy="true">
        <Skeleton variant="circle" height="var(--lucky-chart-ring-size, 56px)" delay={80} />
      </div>
    )
  }
  if (occupancy === null) return null
  const percent = occupancy.percent
  // dsh's `context.aria` string, the meter's tooltip + accessible name.
  const label = tc('chart.contextUsed', { percent })
  return (
    <div className={m('usage-ring')} title={label} role="img" aria-label={label}>
      <svg viewBox="0 0 14 14" width={14} height={14} aria-hidden>
        <circle className={m('usage-ring-track')} cx="7" cy="7" r={RADIUS} />
        <circle
          className={m('usage-ring-fill')}
          cx="7"
          cy="7"
          r={RADIUS}
          strokeDasharray={`${(CIRCUMFERENCE * percent) / 100} ${CIRCUMFERENCE}`}
          transform="rotate(-90 7 7)"
        />
      </svg>
      <span className={m('usage-ring-pct')}>{`${percent}%`}</span>
    </div>
  )
}
