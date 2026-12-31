// Gateway panel — visualization + management for the @lucky/dsh-gateway
// plugin (multi-platform messaging gateway), served by the gateway RPC.
// Overview: service state hero, per-instance connection list, traffic chart.
// Tabs: 实例配置 (config draft editor, one PUT) and 运行日志. Everything is
// keyed by gateway instance id, so one platform can run several instances.
// The plugin's status/logs are boot-scoped memory — 503 while the dsh host
// boots renders the offline state, never an error page.
import { useEffect, useMemo, useState } from 'react'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { getLocaleSnapshot, useT } from '@lucky/client-runtime/i18n.js'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, EmptyState, Icon, RefreshButton, Skeleton } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import {
  gatewayConfig,
  gatewayLogs,
  gatewayStatus,
  saveGatewayConfig,
  type GatewayConfig,
  type GatewayPlatformStatus,
  type PlatformConfig,
} from '@lucky/client-runtime/apis/gateway.js'
import { listSessions } from '@lucky/client-runtime/apis/sessions.js'
import { connectEvents } from '@lucky/client-runtime/core/api-client.js'
import { useSaveAction } from '@lucky/client-runtime/hooks/use-save-action.js'
import { useUI } from '@lucky/client-runtime/stores/index.js'
import { platformMeta } from './gateway/platform'
import { PlatformMark } from './gateway/platform-mark'
import { GatewayMetricsChart } from './gateway/metrics-chart'
import { PlatformForm } from './gateway/platform-form'
import { GatewayLogs } from './gateway/logs'
import css from './gateway-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { NS } from './locales.js'

const m = makeScoped(css)

const sumMetrics = (status: {
  metrics: Record<string, { inbound: number; outbound: number; failed: number }>
}): {
  inbound: number
  outbound: number
  failed: number
} => {
  let inbound = 0
  let outbound = 0
  let failed = 0
  for (const v of Object.values(status.metrics)) {
    inbound += v.inbound
    outbound += v.outbound
    failed += v.failed
  }
  return { inbound, outbound, failed }
}

/** Carry the server's session bindings onto a draft before it is saved. The
 *  save replaces the whole document, so an unobserved field would otherwise be
 *  written from a stale draft — and this panel does not own the binding: the
 *  server binds it when an instance's first inbound message lands, while the
 *  draft only follows the server until the operator edits. */
const carryServerBindings = (draft: GatewayConfig, server: GatewayConfig): GatewayConfig => ({
  ...draft,
  platforms: Object.fromEntries(
    Object.entries(draft.platforms).map(([id, p]) => [id, {
      ...p,
      sessionId: server.platforms[id]?.sessionId,
      lastChatId: server.platforms[id]?.lastChatId,
      credentialRefs: { ...server.platforms[id]?.credentialRefs, ...p.credentialRefs },
    }]),
  ),
})

/** Canonical value for the save-button diff: drops the server-owned fields
 *  (credential presence/refs and chat/session bindings persisted on their own)
 *  so only user-editable config values decide whether the save button shows. */
const editableConfigValue = (cfg: GatewayConfig): unknown => ({
  platforms: Object.fromEntries(
    Object.entries(cfg.platforms).map(([id, p]) => {
      const copy: Partial<PlatformConfig> = { ...p }
      delete copy.credentialConfigured
      delete copy.credentialRefs
      delete copy.sessionId
      delete copy.lastChatId
      return [id, copy]
    }),
  ),
  sessionReset: cfg.sessionReset,
})

/** Structural equality ignoring undefined keys and object key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => sameValue(v, b[i]))
  }
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  const ka = Object.keys(ra).filter(k => ra[k] !== undefined)
  const kb = Object.keys(rb).filter(k => rb[k] !== undefined)
  if (ka.length !== kb.length) return false
  return ka.every(k => Object.hasOwn(rb, k) && sameValue(ra[k], rb[k]))
}

export function GatewayPanel(): React.JSX.Element {
  const t = useT(NS)
  const locale = getLocaleSnapshot().locale
  const tabItems = [
    { value: 'config', label: t('tabs.config') },
    { value: 'logs', label: t('tabs.logs') },
  ]
  const queryClient = useQueryClient()
  const [uiState] = useUI()
  const [tab, setTab] = useState('config')
  const [draft, setDraft] = useState<GatewayConfig | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  /** Re-pull the gateway data — the session picker's rows read the backend's
   *  session list, so they go with it (the only remedy while the event socket
   *  is down). */
  const refresh = async (): Promise<void> => {
    await Promise.all(
      ['status', 'config', 'logs', 'sessions'].map(key =>
        queryClient.invalidateQueries({ queryKey: ['gateway', key] }),
      ),
    )
  }
  function refreshNow(): void {
    setRefreshing(true)
    void refresh().finally(() => { setRefreshing(false) })
  }
  useRefreshOnActivate(() => { void refresh() })

  // Every read below is push-driven: the gateway engine announces each burst
  // of activity (a log line or a config write) on the bus, so an unbound chat's
  // first message — which creates and binds a session server-side — reaches
  // this panel without a poll and without the operator leaving the page.
  const { data: status } = useQuery({
    queryKey: ['gateway', 'status'],
    queryFn: gatewayStatus,
  })
  const { data: logs } = useQuery({
    queryKey: ['gateway', 'logs'],
    queryFn: gatewayLogs,
    // Only hit /logs while the log tab is actually open.
    enabled: tab === 'logs',
  })
  const { data: config, error: configError } = useQuery({
    queryKey: ['gateway', 'config'],
    queryFn: gatewayConfig,
  })
  // Instance session pickers read the same session list the agents panel does.
  const { data: sessions } = useQuery({
    queryKey: ['gateway', 'sessions'],
    queryFn: () => listSessions({ stats: false }),
  })
  // `sessionFilter: false`: a gateway instance's session is rarely the window's
  // active one, and the server filter would drop exactly the event that says
  // its list moved.
  useEffect(
    () =>
      connectEvents(
        (event) => {
          if (event === 'gateway.changed') {
            for (const key of ['status', 'config', 'logs', 'sessions']) {
              void queryClient.invalidateQueries({ queryKey: ['gateway', key] })
            }
            return
          }
          // A session created or deleted anywhere re-reads the picker rows and
          // the config (the server drops a binding whose session is gone).
          if (event !== 'session.added' && event !== 'session.removed') return
          for (const key of ['sessions', 'config']) void queryClient.invalidateQueries({ queryKey: ['gateway', key] })
        },
        () => {},
        undefined,
        { sessionFilter: false },
      ),
    [queryClient],
  )
  // The picker offers every session the backend lists. A session an instance
  // is already bound to is listed even when the backend no longer returns it
  // (archived, or a subagent child still dropped), labelled as gone — the
  // field's current value must never become unresolvable: the dropdown renders
  // a bare id for a value with no matching row, which reads as a correct
  // binding and survives a save.
  const pickableSessions = useMemo(() => {
    // Every session dsh holds is bindable — a turn-less one included, since
    // the gateway may as well be what gives it its first turn.
    const rows = sessions ?? []
    const listed = rows
    const shown = new Set(listed.map(s => s.id))
    const byId = new Map(rows.map(s => [s.id, s]))
    const bound = [...new Set(Object.values(draft?.platforms ?? {}).map(p => p.sessionId))].filter(
      (id): id is string => !!id && !shown.has(id),
    )
    // The row's `title` is what the picker renders as the option's secondary
    // line, so the synthesized row names the session's state there.
    return [
      ...listed,
      ...bound.map(id => byId.get(id) ?? { id, model: '', createdAt: 0, active: false, title: t('session.deletedOrArchived') }),
    ]
  }, [sessions, uiState.settings?.sessionId, draft, locale])

  // Draft follows the server copy until the user edits; a save clears dirty
  // so the next fetch re-syncs (external changes reach the form again).
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    if (config && !dirty) setDraft(config)
  }, [config, dirty])
  const configLoadError = configError ? localizedError(configError) : null
  const changed = draft !== null && config !== undefined
    && !sameValue(editableConfigValue(draft), editableConfigValue(config))

  const save = useSaveAction({
    /** A save replaces the whole document, so a copy that moved on the server
     *  since the last read would be overwritten unseen. Re-read and refuse on a
     *  mismatch: the draft stays on screen and the operator sees why. */
    action: async () => {
      if (!draft) throw new Error(t('error.configNotLoaded'))
      const server = await gatewayConfig()
      const base = queryClient.getQueryData<GatewayConfig>(['gateway', 'config'])
      if (base && !sameValue(editableConfigValue(server), editableConfigValue(base))) {
        throw new Error(t('error.serverChanged'))
      }
      const result = await saveGatewayConfig(carryServerBindings(draft, server))
      if (!result.ok) throw new Error(t('error.saveFailed'))
      queryClient.setQueryData(['gateway', 'status'], result.status)
      // Re-read the persisted document before clearing dirty so the draft
      // never syncs from the stale pre-save cache and snaps back.
      const saved = await gatewayConfig()
      queryClient.setQueryData(['gateway', 'config'], saved)
      setDraft(saved)
      setDirty(false)
      await refresh()
      return result
    },
    minSuccessMs: 1200,
    onComplete: () => { save.reset(true) },
  })

  const statusById = useMemo(() => {
    const map = new Map<string, GatewayPlatformStatus>()
    for (const p of status?.platforms ?? []) map.set(p.id, p)
    return map
  }, [status])

  // Every read below is indeterminate until its query lands — the hero,
  // counters, connection list and chart must never render the defaults of a
  // read that has not answered yet ("not yet known" is not "none").
  const loadingStatus = status === undefined
  const available = status?.available ?? false
  const totals = status ? sumMetrics(status) : { inbound: 0, outbound: 0, failed: 0 }
  const hasTraffic = totals.inbound + totals.outbound + totals.failed > 0

  // Hero counters — labels are static, only the numbers are unknown.
  const heroStats: Array<{ label: string; value: React.ReactNode; bad?: boolean }> = [
    { label: t('hero.inbound'), value: loadingStatus ? <Skeleton height={19} width={36} /> : totals.inbound },
    { label: t('hero.outbound'), value: loadingStatus ? <Skeleton height={19} width={36} delay={50} /> : totals.outbound },
    {
      label: t('hero.failed'),
      value: loadingStatus ? <Skeleton height={19} width={36} delay={100} /> : totals.failed,
      bad: true,
    },
    {
      label: t('hero.connected'),
      value: loadingStatus ? <Skeleton height={19} width={36} delay={150} /> : status.connected.length,
    },
  ]

  return (
    <section className={m('gw-panel')}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('panel.title')}</h3>
          <span className="panel-page-sub">{t('panel.subtitle')}</span>
        </div>
        <div className="panel-page-actions">
          <RefreshButton
            label={t('panel.refresh')}
            busyLabel={t('panel.refreshing')}
            busy={refreshing}
            onClick={refreshNow}
          />
        </div>
      </header>

      {/* Service hero — plugin availability + boot-scoped counters. */}
      <div
        className={m('gw-hero')}
        role={loadingStatus ? 'status' : undefined}
        aria-label={loadingStatus ? t('hero.loading') : undefined}
      >
        <div className={m('gw-hero-state')}>
          {loadingStatus ? (
            <Skeleton variant="circle" height={9} />
          ) : (
            <i className={m(`gw-state-dot is-${available ? 'connected' : 'off'}`)} aria-hidden />
          )}
          <div>
            {loadingStatus ? (
              <>
                <Skeleton height={15} width={132} />
                <Skeleton height={11} width={228} style={{ marginTop: 6 }} />
              </>
            ) : (
              <>
                <span className={m('gw-hero-title')}>{available ? t('hero.running') : t('hero.offline')}</span>
                <span className={m('gw-hero-sub')}>
                  {available
                    ? t('hero.runningSub', { count: status.connected.length })
                    : t('hero.offlineSub')}
                </span>
              </>
            )}
          </div>
        </div>
        <div className={m('gw-hero-stats')}>
          {heroStats.map(s => (
            <div key={s.label} className={m('gw-stat')}>
              <span className={m('gw-stat-label')}>{s.label}</span>
              <span className={m(`gw-stat-value${s.bad ? ' is-bad' : ''}`)}>{s.value}</span>
            </div>
          ))}
        </div>
      </div>

      <div className={m('gw-charts-row')}>
        <div className={m('gw-card')}>
          <span className={m('gw-card-title')}>{t('chart.title')}</span>
          {loadingStatus ? (
            <div className={m('gw-chart-plot')} aria-hidden>
              <Skeleton style={{ width: '100%', height: '100%' }} />
            </div>
          ) : hasTraffic ? (
            <div className={m('gw-chart-plot')}>
              <GatewayMetricsChart metrics={status.metrics} />
            </div>
          ) : (
            <div className={m('gw-card-empty')}>{t('chart.empty')}</div>
          )}
        </div>
        <div className={m('gw-card')}>
          <span className={m('gw-card-title')}>
            {t('conn.title')}
            <span className={m('gw-card-count')}>
              {loadingStatus ? <Skeleton width={20} height={13} /> : status.platforms.length}
            </span>
          </span>
          {loadingStatus ? (
            <ul className={m('gw-conn-list')} aria-hidden>
              {[0, 1].map(i => (
                <li key={i} className={m('gw-conn-row')}>
                  <Skeleton variant="circle" height={26} delay={i * 60} />
                  <Skeleton height={12} width={96} delay={i * 60 + 30} />
                  <Skeleton height={12} width={54} delay={i * 60 + 60} />
                </li>
              ))}
            </ul>
          ) : status.platforms.length > 0 ? (
            <ul className={m('gw-conn-list')}>
              {status.platforms.map(p => (
                <li key={p.id} className={m('gw-conn-row')}>
                  <span className={m(`gw-conn-ico is-${p.state}`)} aria-hidden>
                    <PlatformMark platform={p.platform} size={15} />
                  </span>
                  <span className={m('gw-conn-name')}>{p.id}</span>
                  <span className={m('gw-conn-key')}>{platformMeta(p.platform).label}</span>
                  {p.error && <span className={m('gw-conn-error')}>{localizedError(p.error)}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <div className={m('gw-card-empty')}>
              {t('conn.empty')}
            </div>
          )}
        </div>
      </div>

      <div className={m('gw-tabs-block')}>
        <div className={m('gw-tabs')}>
          <div className={m('gw-tabs-capsule')} role="tablist" aria-label={t('tabs.aria')}>
            {tabItems.map(item => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={tab === item.value}
                className={m(`gw-tabs-trigger${tab === item.value ? ' is-active' : ''}`)}
                onClick={() => { setTab(item.value) }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {tab === 'config' && (changed || save.phase !== 'idle') && (
            <div className={m('gw-save')} data-phase={save.phase}>
              <Button
                variant="primary"
                disabled={save.phase === 'saving' || save.phase === 'success' || !draft || !changed}
                loading={save.phase === 'saving'}
                onClick={() => {
                  if (draft) void save.submit()
                }}
              >
                {save.phase === 'saving' ? (
                  t('save.saving')
                ) : save.phase === 'success' ? (
                  <span className={m('gw-save-label')}><Icon name="check" size={14} /> {t('save.saved')}</span>
                ) : save.phase === 'error' ? (
                  <span className={m('gw-save-label')}><Icon name="alert-triangle" size={14} /> {t('save.retry')}</span>
                ) : (
                  <span className={m('gw-save-label')}><IconCheckOutlineRegular size={14} /> {t('save.saveAndReconnect')}</span>
                )}
              </Button>
            </div>
          )}
        </div>

        {tab === 'config' &&
          (configLoadError ? (
            <EmptyState variant="error" title={t('error.configLoadFailed')} hint={configLoadError} />
          ) : draft ? (
            <>
              {save.phase === 'error' && save.error && (
                <p className={m('gw-editor-error')} role="alert">{t('error.saveFailedWith', { error: save.error })}</p>
              )}
              {save.phase === 'success' && (
                <p className={m('gw-saved-hint')} role="status">{t('save.successHint')}</p>
              )}
              <PlatformForm
                draft={draft}
                onChange={(next, recorded) => {
                  setDraft(next)
                  // A recorded edit only mirrors a write the server already
                  // made — it must not arm the whole-document save.
                  if (!recorded) {
                    setDirty(true)
                    if (save.phase === 'error' || save.phase === 'success') save.reset(true)
                  }
                }}
                statusById={statusById}
                statusLoaded={!loadingStatus}
                sessionsLoaded={sessions !== undefined}
                sessions={pickableSessions}
                onRefresh={() => { void refresh() }}
              />
            </>
          ) : (
            <div className={m('gw-config')} role="status" aria-label={t('panel.loadingConfig')}>
              <div className={m('gw-config-side')}>
                <div className={m('gw-config-list')} aria-hidden>
                  {[0, 1].map(i => (
                    <Skeleton key={i} height={36} radius={8} delay={i * 60} />
                  ))}
                </div>
              </div>
              <div className={m('gw-config-editor')} aria-hidden>
                {[0, 1, 2].map(i => (
                  <Skeleton key={i} height={46} radius={8} delay={150 + i * 50} />
                ))}
              </div>
            </div>
          ))}
        {tab === 'logs' && <GatewayLogs logs={logs ?? null} />}
      </div>

      {/* Plugin extension point — platforms beyond the built-in 8 register via
          the gateway plugin's adapter registry at runtime. */}
      <p className={m('gw-ext-hint')}>
        {t('panel.extHint')}
      </p>
    </section>
  )
}
