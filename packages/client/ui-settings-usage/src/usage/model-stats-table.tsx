// Model stats table — cc-switch ModelStatsTable parity: per-model requests /
// tokens / total cost / avg cost per request, cost DESC.
import { EmptyState, Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useModelStats } from './query'
import { fmtInt, fmtUsd, parseFiniteNumber, type TrendRange } from './shared'

const m = makeScoped(css)

export function ModelStatsTable({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const { data, isLoading, error, refetch } = useModelStats(range, session)
  const rows = data ?? []
  const loadError = error ? error.message : null
  return (
    <div className={m('usage-table-card')}>
      {loadError ? (
        <EmptyState
          variant="error"
          title="加载失败"
          hint={loadError}
          action={{ label: '重试', onClick: () => { void refetch() } }}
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
                <th className={m('left')}>模型</th>
                <th className={m('right')}>请求数</th>
                <th className={m('right')}>Tokens</th>
                <th className={m('right')}>总成本</th>
                <th className={m('right')}>平均成本</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className={m('usage-table-empty')}>
                    暂无数据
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
