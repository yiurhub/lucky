// Gateway log viewer — the plugin's in-memory ring (last 200) rendered
// newest-first. Level-tinted glyph, platform mark when the scope carries one,
// mono text; ring resets on backend restart, so the empty state says exactly
// that.
import { useMemo } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import type { GatewayLogEntry } from '@lucky/client-runtime/apis/gateway.js'
import { Skeleton } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-gateway/gateway-panel.module.css'
import { NS } from '@lucky/ui-settings-gateway/locales.js'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { platformOfScope } from './platform'
import { PlatformMark } from './platform-mark'

const m = makeScoped(css)

const timeOf = (ts: number): string => {
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** `logs: null` means the ring has not been read yet — distinct from an
 *  empty ring, which is the ordinary state on a fresh boot. */
export function GatewayLogs({ logs }: { logs: GatewayLogEntry[] | null }): React.JSX.Element {
  const t = useT(NS)
  // Reversal memoized on the ring identity — not per render.
  const rows = useMemo(() => [...(logs ?? [])].reverse(), [logs])
  if (logs === null) {
    return (
      <div className={m('gw-logs')} role="status" aria-label={t('logs.loading')}>
        {[0, 1, 2].map(i => (
          <div key={i} className={m('gw-log-row')} aria-hidden>
            {/* `.gw-log-row` is baseline-aligned; the real level dot opts
                into centring, so its placeholder must too. */}
            <Skeleton variant="circle" height={7} delay={i * 60} style={{ alignSelf: 'center' }} />
            <Skeleton height={11} width={54} delay={i * 60 + 20} />
            <Skeleton height={11} width={84} delay={i * 60 + 40} />
            <Skeleton height={11} width="46%" delay={i * 60 + 60} />
          </div>
        ))}
      </div>
    )
  }
  if (logs.length === 0) {
    return <p className={m('gw-logs-empty')}>{t('logs.empty')}</p>
  }
  return (
    <div className={m('gw-logs')} role="log" aria-label={t('logs.aria')}>
      {rows.map((l, i) => {
        const platform = platformOfScope(l.scope)
        return (
          <div key={`${l.ts}-${i}`} className={m('gw-log-row')}>
            <i className={m(`gw-log-level is-${l.level}`)} aria-hidden />
            <span className={m('gw-log-time')}>{timeOf(l.ts)}</span>
            {platform && (
              <span className={m('gw-log-plat')} aria-hidden>
                <PlatformMark platform={platform} size={12} />
              </span>
            )}
            <span className={m('gw-log-scope')}>{l.scope}</span>
            <span className={m('gw-log-text')}>{l.text}</span>
          </div>
        )
      })}
    </div>
  )
}
