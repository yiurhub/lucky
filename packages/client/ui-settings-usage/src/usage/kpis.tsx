// Usage hero — cc-switch UsageHero parity: big real-token figure with an ≈
// badge, a requests/cost sub-panel, a mini-stats grid (输入·命中 / 输入·未命中 /
// 缓存写入 / 输出) and an animated hit-rate bar. Pure presenter over the shared
// `UsageFetchHandle` (./shared): no fetch, no polled refresh. The filter row
// (范围 / Session) lives in the page header (../usage-panel.tsx).
import { useMemo } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { fmtCost, fmtTokens, type UsageFetchHandle } from './shared'
import { useChartTheme } from './chart-theme'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

/** Filter-free hero — the page header owns range/scope now. */
export function UsageHero({ handle }: { handle: UsageFetchHandle }): React.JSX.Element {
  const t = useT(NS)
  const { block, loadError } = handle
  const theme = useChartTheme()

  // 后端已归一化 fresh input：输入·未命中 = totalInputTokens；命中 = cacheRead；
  // 写入 = cacheWrite；输出 = outputTokens。命中率 = cacheRead / (fresh +
  // cacheRead + cacheWrite)（cc-switch cacheable_input 口径）。
  const stats = useMemo(() => {
    if (!block) return null
    const fresh = block.totalInputTokens
    const output = block.totalOutputTokens
    const cacheRead = block.totalCacheRead
    const cacheWrite = block.totalCacheWrite
    const totalInput = fresh + cacheRead + cacheWrite
    return {
      tokens: block.totalTokens,
      messages: block.totalMessages,
      cost: block.totalCost,
      fresh,
      output,
      cacheRead,
      cacheWrite,
      hitPct: totalInput > 0 ? Math.min(100, (cacheRead / totalInput) * 100) : 0,
    }
  }, [block])

  return (
    <div className={m('usage-hero')}>
      {loadError ? (
        <EmptyState variant="error" title={t('common.loadFailed')} hint={loadError} />
      ) : !stats ? (
        <UsageHeroSkeleton />
      ) : (
        <>
          <div className={m('usage-hero-top')}>
            <div className={m('usage-hero-title')}>
              <div className={m('usage-hero-caption')}>
                <span className={m('usage-hero-accent')}>{t('hero.caption')}</span>
              </div>
              <div className={m('usage-hero-number')}>
                <span className={m('usage-hero-value')}>{stats.tokens.toLocaleString()}</span>
                <Tag tone="neutral">≈ {fmtTokens(stats.tokens)}</Tag>
              </div>
            </div>
            <div className={m('usage-hero-sub')}>
              <div className={m('usage-hero-stat')}>
                <span className={m('usage-hero-stat-label')}>{t('data.requests')}</span>
                <span className={m('usage-hero-stat-value')}>
                  <span className={m('usage-hero-ico usage-hero-ico--accent')} aria-hidden />
                  {stats.messages.toLocaleString()}
                </span>
              </div>
              <span className={m('usage-hero-divider')} aria-hidden />
              <div className={m('usage-hero-stat')}>
                <span className={m('usage-hero-stat-label')}>{t('data.cost')}</span>
                <span className={m('usage-hero-stat-value')}>{fmtCost(stats.cost)}</span>
              </div>
            </div>
          </div>
          <div className={m('usage-mini-stats')}>
            <MiniStat accent={theme.ok} label={t('stat.inputHit')} value={fmtTokens(stats.cacheRead)} />
            <MiniStat accent={theme.warning} label={t('stat.inputMiss')} value={fmtTokens(stats.fresh)} />
            <MiniStat accent={theme.accent} label={t('stat.cacheWrite')} value={fmtTokens(stats.cacheWrite)} />
            <MiniStat accent={theme.textMuted} label={t('data.output')} value={fmtTokens(stats.output)} />
            <div className={m('usage-hit')}>
              <div className={m('usage-hit-head')}>
                <span className={m('usage-hit-label')}>{t('hero.hitRate')}</span>
                <span className={m('usage-hit-pct')}>{stats.hitPct >= 99.95 ? '100' : stats.hitPct.toFixed(1)}%</span>
              </div>
              <div className={m('usage-hit-track')}>
                <div className={m('usage-hit-fill')} style={{ width: `${stats.hitPct}%` }} />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** One mini-stat — accent dot + uppercase label + tabular value. */
function MiniStat({ accent, label, value }: { accent: string; label: string; value: string }): React.JSX.Element {
  return (
    <div className={m('usage-mini-stat')}>
      <div className={m('usage-mini-stat-head')}>
        <span
          className={m('usage-mini-dot')}
          style={{ background: accent, boxShadow: `0 0 6px ${accent}55` }}
          aria-hidden
        />
        {label}
      </div>
      <div className={m('usage-mini-stat-value')}>{value}</div>
    </div>
  )
}

/** Hero skeleton — big number line, sub-panel, and four stat tiles. */
function UsageHeroSkeleton(): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={m('usage-hero')} role="status" aria-label={t('hero.skeletonAria')}>
      <div className={m('usage-hero-top')}>
        <div className={m('usage-hero-title')}>
          <Skeleton height={10} width={150} delay={0} />
          <Skeleton height={30} width={210} delay={50} style={{ marginTop: 8 }} />
        </div>
        <div className={m('usage-hero-sub')}>
          <Skeleton height={30} width={130} delay={80} />
        </div>
      </div>
      <div className={m('usage-mini-stats')}>
        {[0, 1, 2].map(i => (
          <div className={m('usage-mini-stat')} key={i}>
            <Skeleton height={9} width={70} delay={i * 50} />
            <Skeleton height={18} width={84} delay={i * 50 + 30} style={{ marginTop: 8 }} />
          </div>
        ))}
        <div className={m('usage-hit')}>
          <Skeleton height={9} width={96} delay={150} />
          <Skeleton height={6} width="100%" delay={180} style={{ marginTop: 10 }} />
        </div>
      </div>
    </div>
  )
}
