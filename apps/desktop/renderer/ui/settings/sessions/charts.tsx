// Session card charts — 4-bar role distribution + circular usage ring.
// SVG-only (no chart library). Pulled out of sessions-panel so the
// card and the timeline can reference the same visualisations.

import type { SessionMessage, SessionStats } from '@shared/types';
import { ROLE_COLOR, ROLE_INITIAL, ROLE_LABEL } from './shared';
import css from '../sessions-panel.module.css';
import { makeScoped } from '../scoped';

const m = makeScoped(css);

const ROLES: SessionMessage['role'][] = ['user', 'assistant', 'tool', 'system'];

/** 4-bar mini chart — one column per role, height proportional to
 *  share of the max count. Only reads `byRole` — accepts the wider
 *  `SessionStats` shape (session card) OR a partial { byRole } (detail
 *  aside) without forcing callers to fabricate fields they don't have. */
export function RoleBars({
  stats,
  total,
}: {
  stats: Pick<SessionStats, 'byRole'> | null;
  total: number;
}): React.JSX.Element {
  const counts = stats ? ROLES.map((r) => stats.byRole[r]) : [0, 0, 0, 0];
  const max = Math.max(1, ...counts);
  return (
    <div
      className={m('role-bars')}
      role="img"
      aria-label={
        stats
          ? `消息分布：${stats.byRole.user} 用户 / ${stats.byRole.assistant} 助手 / ${stats.byRole.tool} 工具`
          : '无消息'
      }
    >
      {ROLES.map((role, i) => {
        const count = counts[i];
        const heightPct = total === 0 ? 12 : Math.max(8, (count / max) * 100);
        return (
          <div className={m('role-bar-col')} key={role} title={`${ROLE_LABEL[role]}: ${count}`}>
            <div className={m('role-bar-track')}>
              <div
                className={m('role-bar-fill')}
                style={{
                  height: `${heightPct}%`,
                  background: total === 0 ? 'var(--dsw-alias-border-l1)' : ROLE_COLOR[role],
                }}
              />
            </div>
            <span className={m('role-bar-label')} style={{ color: ROLE_COLOR[role] }}>
              {ROLE_INITIAL[role]}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** SVG-based donut. Two arcs: a faint track + a coloured progress arc
 *  whose length matches `pct` of the circumference. Colour shifts
 *  cyan → amber → red as usage climbs past 50 / 80%.
 *
 *  The SVG keeps a fixed coordinate system (viewBox 0 0 56 56) so
 *  the math is reproducible; the rendered size is owned by
 *  `--c-chart-ring-size` on `.usage-ring svg` so every usage-ring in
 *  the app rescales together when the token changes. */
export function UsageRing({ pct, stats }: { pct: number; stats: SessionStats | null }): React.JSX.Element {
  const SIZE = 56;
  const R = 22;
  const C = 2 * Math.PI * R;
  const clamped = Math.max(0, Math.min(100, pct));
  const dash = (clamped / 100) * C;
  const fill =
    clamped > 80
      ? 'var(--dsw-alias-state-error-primary)'
      : clamped > 50
        ? 'var(--dsw-alias-state-warn-label)'
        : 'var(--dsw-alias-state-business-primary)';
  // Tooltip shows the post-compaction prompt size (currentTokens /
  // contextWindow) — the same number the arc is drawn from. The
  // lifetime cumulative lives in the detail aside / usage tab, not here.
  const tip =
    stats && stats.contextWindow > 0
      ? `${stats.currentTokens.toLocaleString()} / ${stats.contextWindow.toLocaleString()} tokens (${pct.toFixed(1)}%)`
      : '未配置 contextWindow';
  return (
    <div className={m('usage-ring')} title={tip}>
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-label={`上下文使用率 ${pct.toFixed(0)}%`}>
        <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke="var(--dsw-alias-border-l1)" strokeWidth="4" />
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          stroke={fill}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${C - dash}`}
          transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
          style={{ transition: 'stroke-dasharray var(--t-base) var(--ease-out)' }}
        />
        <text
          x={SIZE / 2}
          y={32}
          textAnchor="middle"
          fontSize="11"
          fontWeight="600"
          fill="var(--dsw-alias-label-primary)"
        >
          {stats?.contextWindow ? `${Math.round(clamped)}%` : '—'}
        </text>
      </svg>
    </div>
  );
}
