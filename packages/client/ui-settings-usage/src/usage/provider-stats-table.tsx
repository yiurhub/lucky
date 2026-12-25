// Provider stats table — cc-switch ProviderStatsTable parity: per-provider
// requests / tokens / cost / success rate / avg latency, cost DESC.
import { Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useProviderStats } from './query'
import { fmtInt, fmtUsd, parseFiniteNumber, type TrendRange } from './shared'

const m = makeScoped(css)

export function ProviderStatsTable({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const { data, isLoading } = useProviderStats(range, session)
  const rows = data ?? []
  return (
    <div className={m('usage-table-card')}>
      {isLoading ? (
        <div className={m('usage-table-loading')}>
          <Skeleton style={{ width: '100%', height: '100%' }} />
        </div>
      ) : (
        <div className={m('usage-table-scroll')}>
          <table className={m('usage-table')}>
            <thead>
              <tr>
                <th className="left">Provider</th>
                <th className="right">请求数</th>
                <th className="right">Tokens</th>
                <th className="right">成本</th>
                <th className="right">成功率</th>
                <th className="right">平均延迟</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className={m('usage-table-empty')}>
                    暂无数据
                  </td>
                </tr>
              ) : (
                rows.map(s => (
                  <tr key={s.provider}>
                    <td className="left">{s.provider}</td>
                    <td className="right">{fmtInt(s.requests)}</td>
                    <td className="right">{fmtInt(s.tokens)}</td>
                    <td className="right">{fmtUsd(parseFiniteNumber(s.cost) ?? 0, 4)}</td>
                    <td className="right">{s.successRate.toFixed(1)}%</td>
                    <td className="right">{s.avgLatencyMs}ms</td>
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
