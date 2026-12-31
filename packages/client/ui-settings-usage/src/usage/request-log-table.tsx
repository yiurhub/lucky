// Request log table — cc-switch RequestLogTable: per-LLM-call rows with a
// status filter and pageSize-20 pagination (prev/next + windowed page numbers +
// ellipsis + jump input). Columns: 时间 / Provider / 模型 / 输入 / 输出 / 总成本 /
// 延迟 / 状态 / 会话. The last column replaces cc-switch's 来源 (its capture
// channel) with the session the call was made in, which is the provenance a
// single-channel ledger can actually state. Cost uses the backend's stored
// totalCostUsd; cache read/write shown as a sub-line under the fresh-input cell.
import { useMemo, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { Dropdown, EmptyState, Skeleton, TextInput } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-usage/usage-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useRequestLogs } from './query'
import { fmtUsd, parseFiniteNumber, type TrendRange } from './shared'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

const PAGE_SIZE = 20
const STATUS_OPTIONS = [200, 400, 401, 429, 500]
const locale = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'zh-CN'

function fmtInt(n: number): string {
  return new Intl.NumberFormat(locale).format(Math.trunc(n))
}
function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function RequestLogTable({ range, session }: { range: TrendRange; session?: string }): React.JSX.Element {
  const t = useT(NS)
  const [status, setStatus] = useState<number | undefined>(undefined)
  const [page, setPage] = useState(0)
  const [pageInput, setPageInput] = useState('')
  const { data, isLoading, error, refetch } = useRequestLogs(range, page, PAGE_SIZE, status, session)
  const logs = data?.data ?? []
  const total = data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const loadError = error ? localizedError(error) : null

  // cc-switch page windowing: ≤9 all pages; else first 3, last 3, and
  // page±1, inserting an ellipsis where consecutive pages jump.
  const pageNumbers = useMemo(() => {
    if (totalPages <= 9) return Array.from({ length: totalPages }, (_, i) => i)
    const set = new Set<number>([0, 1, 2, totalPages - 3, totalPages - 2, totalPages - 1, page - 1, page, page + 1])
    return Array.from(set)
      .filter(n => n >= 0 && n < totalPages)
      .sort((a, b) => a - b)
  }, [page, totalPages])

  const goToPage = (): void => {
    const n = Number(pageInput)
    if (/^\d+$/.test(pageInput) && n >= 1 && n <= totalPages) setPage(n - 1)
    setPageInput('')
  }

  return (
    <div className={m('usage-table-card')}>
      <div className={m('usage-table-toolbar')}>
        <Dropdown
          variant="field"
          value={status?.toString() ?? 'all'}
          onValueChange={(v) => {
            setStatus(v === 'all' ? undefined : Number(v))
            setPage(0)
          }}
          items={[
            { value: 'all', label: t('log.statusAll') },
            ...STATUS_OPTIONS.map(s => ({ value: String(s), label: s === 200 ? '200 OK' : String(s) })),
          ]}
        />
      </div>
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
                <th>{t('data.time')}</th>
                <th>{t('data.provider')}</th>
                <th>{t('data.model')}</th>
                <th>{t('data.input')}</th>
                <th>{t('data.output')}</th>
                <th>{t('data.totalCost')}</th>
                <th>{t('data.latency')}</th>
                <th>{t('data.status')}</th>
                <th className={m('session-col')}>{t('data.session')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={9} className={m('usage-table-empty')}>
                    {t('common.noData')}
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const cost = parseFiniteNumber(log.totalCostUsd)
                  const unpriced =
                    cost === 0 &&
                    (log.inputTokens > 0 || log.outputTokens > 0 || log.cacheRead > 0 || log.cacheWrite > 0)
                  return (
                    <tr key={log.requestId}>
                      <td className="time">{fmtTime(log.createdAt)}</td>
                      <td>{log.provider}</td>
                      <td className="mono" title={log.model}>
                        {log.model}
                      </td>
                      <td>
                        <span>{fmtInt(log.inputTokens)}</span>
                        {(log.cacheRead > 0 || log.cacheWrite > 0) && (
                          <span className={m('cache-sub')}>
                            {log.cacheRead > 0 && `R${fmtInt(log.cacheRead)}`}
                            {log.cacheRead > 0 && log.cacheWrite > 0 && '·'}
                            {log.cacheWrite > 0 && `W${fmtInt(log.cacheWrite)}`}
                          </span>
                        )}
                      </td>
                      <td>{fmtInt(log.outputTokens)}</td>
                      <td>{unpriced ? t('log.unpriced') : fmtUsd(cost ?? 0, 4)}</td>
                      <td className="time">{log.latencyMs != null ? `${(log.latencyMs / 1000).toFixed(1)}s` : '—'}</td>
                      <td>
                        <span
                          className={log.statusCode >= 200 && log.statusCode < 300 ? m('status-ok') : m('status-bad')}
                        >
                          {log.statusCode}
                        </span>
                      </td>
                      <td className={`mono dim ${m('session-col')}`}>
                        <span className={m('session-cell')} title={log.sessionId}>
                          {log.sessionId}
                        </span>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      )}
      <div className={m('usage-table-pager')}>
        <span>{t('log.total', { total })}</span>
        <div className={m('usage-pager-nav')}>
          <button
            type="button"
            className={m('usage-pager-btn')}
            disabled={page === 0}
            onClick={() => { setPage(Math.max(0, page - 1)) }}
            aria-label={t('log.prevPage')}
          >
            ‹
          </button>
          {pageNumbers.map((n, i, arr) => (
            <span key={n} className={m('usage-pager-group')}>
              {i > 0 && arr[i - 1] !== n - 1 && <span className={m('usage-pager-ellipsis')}>…</span>}
              <button
                type="button"
                className={m(`usage-pager-btn is-num${n === page ? ' active' : ''}`)}
                aria-current={n === page ? 'page' : undefined}
                onClick={() => { setPage(n) }}
              >
                {n + 1}
              </button>
            </span>
          ))}
          <button
            type="button"
            className={m('usage-pager-btn')}
            disabled={page >= totalPages - 1}
            onClick={() => { setPage(Math.min(totalPages - 1, page + 1)) }}
            aria-label={t('log.nextPage')}
          >
            ›
          </button>
          <div className={m('usage-pager-jump')}>
            <TextInput
              className={m('usage-pager-input')}
              type="text"
              inputMode="numeric"
              value={pageInput}
              onValueChange={setPageInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') goToPage()
              }}
              placeholder={t('log.pagePlaceholder')}
              aria-label={t('log.jumpAria')}
            />
            <button type="button" className={m('usage-pager-btn')} onClick={goToPage}>
              {t('log.jump')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
