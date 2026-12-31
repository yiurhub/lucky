// Model stats table — cc-switch ModelStatsTable parity: per-model requests /
// tokens / total cost / avg cost per request, cost DESC.
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useModelStats } from './query'
import { fmtInt, fmtUsd, parseFiniteNumber, type TrendRange } from './shared'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

export function ModelStatsTable({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const t = useT(NS)
  const { data, isLoading, error, refetch } = useModelStats(range, session)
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
                <th className={m('left')}>{t('data.model')}</th>
                <th className={m('right')}>{t('data.requests')}</th>
                <th className={m('right')}>{t('data.tokens')}</th>
                <th className={m('right')}>{t('data.totalCost')}</th>
                <th className={m('right')}>{t('data.avgCost')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className={m('usage-table-empty')}>
                    {t('common.noData')}
                  </td>
                </tr>
              ) : (
                rows.map(s => (
                  <tr key={s.model}>
                    <td className={m('left mono')}>{s.model}</td>
                    <td className={m('right')}>{fmtInt(s.requests)}</td>
                    <td className={m('right')}>{fmtInt(s.tokens)}</td>
                    <td className={m('right')}>{fmtUsd(parseFiniteNumber(s.cost) ?? 0, 4)}</td>
                    <td className={m('right')}>{fmtUsd(parseFiniteNumber(s.avgCostPerRequest) ?? 0, 6)}</td>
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
