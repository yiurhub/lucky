// Provider stats table — cc-switch ProviderStatsTable parity: per-provider
// requests / tokens / cost / success rate / avg latency, cost DESC.
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useProviderStats } from './query'
import { fmtInt, fmtUsd, parseFiniteNumber, type TrendRange } from './shared'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export function ProviderStatsTable({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const t = useT(NS)
  const { data, isLoading, error, refetch } = useProviderStats(range, session)
  const rows = data ?? []
  const loadError = error ? localizedError(error) : null
  return (
    <div className={m('usage-table-card')}>
      {loadError ? (
        <EmptyState
          variant="error"
          title={t('common.loadFailed')}
          hint={loadError}
          action={{ label: t('common.retry'), onClick: () => { void refetch() } }}
        />
      ) : isLoading ? (
        <div className={m('usage-table-loading')}>
          <Skeleton style={{ width: '100%', height: '100%' }} />
        </div>
      ) : (
        <div className={m('usage-table-scroll')}>
          <table className={m('usage-table')}>
            <thead>
              <tr>
                <th className={m('left')}>{t('data.provider')}</th>
                <th className={m('right')}>{t('data.requests')}</th>
                <th className={m('right')}>{t('data.tokens')}</th>
                <th className={m('right')}>{t('data.cost')}</th>
                <th className={m('right')}>{t('data.successRate')}</th>
                <th className={m('right')}>{t('data.avgLatency')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className={m('usage-table-empty')}>
                    {t('common.noData')}
                  </td>
                </tr>
              ) : (
                rows.map(s => (
                  <tr key={s.provider}>
                    <td className={m('left')}>{s.provider}</td>
                    <td className={m('right')}>{fmtInt(s.requests)}</td>
                    <td className={m('right')}>{fmtInt(s.tokens)}</td>
                    <td className={m('right')}>{fmtUsd(parseFiniteNumber(s.cost) ?? 0, 4)}</td>
                    <td className={m('right')}>{s.successRate.toFixed(1)}%</td>
                    <td className={m('right')}>{s.avgLatencyMs}ms</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
