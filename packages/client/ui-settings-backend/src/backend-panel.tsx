// Config (配置) panel — the frontend settings (the client preferences in the
// window's own storage over the host's `~/.lucky/live2d-config.json` fields,
// exposed via `getSettings()` and edited through `updateSettings()`) and the
// backend `~/.lucky/config.json` (the agent's live config, via
// `exportConfig()`, read-only here).
//
// A segmented switch at the top flips between the two sources so both
// live in one panel without doubling the chrome. Each source runs its
// own load state machine — the backend binds its port after init, so a
// status-0 read backs off and re-probes before surfacing as an error.

import { useEffect, useRef, useState } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import type { BackendEnvelope, Settings } from '@lucky/contracts/types.js'
import { LoadingIndicator } from '@lucky/ui-primitives'
import { Button, EmptyState, RefreshButton, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { FrontendSettings, FormSection, FormRow } from './frontend-settings.js'
import { useUIActions } from '@lucky/client-runtime/stores/index.js'
import css from './backend-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { NS } from './locales.js'
import { getSettings } from '@lucky/client-runtime/stores/index.js'
import { getBackendUrl } from '@lucky/client-runtime/apis/base.js'
import { exportConfig } from '@lucky/client-runtime/apis/config.js'
import { animate, stagger } from 'animejs'
import { prefersReducedMotion } from '@lucky/client-runtime/utils/animations/index.js'

const m = makeScoped(css)

type Source = 'frontend' | 'backend'

/** Per-source load state; error keeps the envelope status so the copy can
 *  tell "backend not reachable yet" (0) apart from an HTTP failure. */
type SourceState =
  | { phase: 'loading' }
  | { phase: 'ok'; data: unknown }
  | { phase: 'error'; status: number; error: string; retriesLeft: number }

/** Connectivity failures re-probe on this backoff before handing retry to the user. */
const BACKOFF_MS = [2000, 4000, 8000]

export function BackendPanel(): React.JSX.Element {
  const t = useT(NS)
  const files: Record<Source, { path: string; title: string; hint: string }> = {
    frontend: {
      path: '~/.lucky/live2d-config.json',
      title: t('source.frontend.title'),
      hint: t('source.frontend.hint'),
    },
    backend: {
      path: '~/.lucky/config.json',
      title: t('source.backend.title'),
      hint: t('source.backend.hint'),
    },
  }
  const [source, setSource] = useState<Source>('frontend')
  const [frontend, setFrontend] = useState<SourceState>({ phase: 'loading' })
  const [backend, setBackend] = useState<SourceState>({ phase: 'loading' })
  const [frontendTick, setFrontendTick] = useState(0)
  const [backendTick, setBackendTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const { toast } = useUIActions()
  // The backend's address as THIS window resolves it — the hint below names
  // where it looked, so a changed port is visible instead of guessed at.
  const [apiBase, setApiBase] = useState('')
  useEffect(() => {
    void getBackendUrl().then(setApiBase).catch(() => undefined)
  }, [])
  // One entrance motion for the body, replayed when the source flips: the
  // path chip, summary, section head and viewer rise in sequence instead of
  // snapping in as a block. Reduced-motion users get the final state directly.
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const stateForMotion =
    source === 'frontend' ? frontend.phase : backend.phase
  useEffect(() => {
    const el = bodyRef.current
    if (!el || prefersReducedMotion()) return
    animate(Array.from(el.children), {
      opacity: [0, 1],
      translateY: [10, 0],
      duration: 300,
      delay: stagger(55),
      easing: 'outQuad',
    })
  }, [source, stateForMotion])

  // Frontend config — the renderer's own Settings (live2d-config.json);
  // a rejected IPC lands in the error state like any other failure.
  useEffect(() => {
    let cancelled = false
    getSettings()
      .then((c) => {
        if (!cancelled) setFrontend({ phase: 'ok', data: c })
      })
      .catch((e: unknown) => {
        if (!cancelled) setFrontend({ phase: 'error', status: 0, error: String(e), retriesLeft: 0 })
      })
    return () => {
      cancelled = true
    }
  }, [frontendTick])

  // Backend config — the agent's config.json (read-only export). Status 0
  // usually means the panel mounted before serve bound its port, so re-probe
  // on the backoff timer (error stays visible) and only then require a manual
  // retry; any other status fails straight through.
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0

    const apply = (r: BackendEnvelope<unknown>): void => {
      if (cancelled) return
      if (r.ok) {
        setBackend({ phase: 'ok', data: r.data })
        return
      }
      const retrying = r.status === 0 && attempt < BACKOFF_MS.length
      setBackend({
        phase: 'error',
        status: r.status,
        error: r.error ?? '',
        retriesLeft: retrying ? BACKOFF_MS.length - attempt : 0,
      })
      if (retrying) {
        timer = setTimeout(() => {
          attempt += 1
          probe()
        }, BACKOFF_MS[attempt])
      }
    }

    const probe = (): void => {
      exportConfig()
        .then(apply)
        .catch((e: unknown): void => { apply({ ok: false, status: 0, error: String(e) }) })
    }

    probe()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [backendTick])

  const state = source === 'frontend' ? frontend : backend
  const meta = files[source]
  const fileForDownload = `lucky-${source === 'frontend' ? 'live2d' : 'backend'}-config.json`

  function downloadJson(): void {
    if (state.phase !== 'ok') return
    const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileForDownload
    a.click()
    // Revoke after the click has handed the blob to the download manager.
    window.setTimeout(() => { URL.revokeObjectURL(url) }, 0)
  }

  async function copyPath(): Promise<void> {
    try {
      await navigator.clipboard.writeText(meta.path)
      toast(t('toast.copiedPath'))
    } catch (e) {
      toast(t('toast.copyFailed', { error: e instanceof Error ? e.message : String(e) }))
    }
  }

  /** Manual retry — re-runs the active source's load from scratch. */
  function refetch(): void {
    setRefreshing(true)
    if (source === 'frontend') {
      setFrontend({ phase: 'loading' })
      setFrontendTick(n => n + 1)
    } else {
      setBackend({ phase: 'loading' })
      setBackendTick(n => n + 1)
    }
  }
  useEffect(() => {
    if (refreshing && state.phase !== 'loading') setRefreshing(false)
  }, [refreshing, state.phase])
  useRefreshOnActivate(() => {
    setFrontendTick(n => n + 1)
    setBackendTick(n => n + 1)
  })

  return (
    // No wrapping Card — flat page: header row + viewer on canvas.
    <section className="panel-page">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('panel.title')}</h3>
          <span className={m('panel-page-sub config-switch')} role="tablist" aria-label={t('source.tabsAria')}>
            <span
              role="tab"
              tabIndex={0}
              aria-selected={source === 'frontend'}
              className={m(`config-switch-item${source === 'frontend' ? ' is-on' : ''}`)}
              onClick={() => { setSource('frontend') }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setSource('frontend')
                }
              }}
            >
              {t('source.frontend.tab')}
            </span>
            <span
              role="tab"
              tabIndex={0}
              aria-selected={source === 'backend'}
              className={m(`config-switch-item${source === 'backend' ? ' is-on' : ''}`)}
              onClick={() => { setSource('backend') }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setSource('backend')
                }
              }}
            >
              {t('source.backend.tab')}
            </span>
          </span>
        </div>
        <div className="panel-page-actions">
          <RefreshButton
            label={t('actions.refresh')}
            busyLabel={t('actions.refreshing')}
            busy={refreshing}
            onClick={refetch}
          />
          <Button variant="ghost" onClick={downloadJson} disabled={state.phase !== 'ok'}>
            <Icon name="arrow-up-right" size={12} /> {t('panel.exportJson')}
          </Button>
        </div>
      </header>
      <div ref={bodyRef} className={m(`backend-config is-${source}`)}>
        <div className={m('backend-file-path')}>
          <span className={m('backend-file-path-icon')} aria-hidden />
          <span className={m('backend-file-path-text')}>{meta.path}</span>
          <span className={m('backend-file-path-tag')}>live</span>
          <button
            type="button"
            className={m('backend-file-copy')}
            aria-label={t('path.copy')}
            title={t('path.copy')}
            onClick={() => { void copyPath() }}
          >
            <Icon name="copy" size={12} />
          </button>
        </div>
        {state.phase === 'loading' ? (
          <ConfigSkeleton />
        ) : state.phase === 'error' ? (
          <EmptyState
            variant="error"
            title={
              state.status === 0
                ? source === 'backend'
                  ? t('error.unreachable')
                  : t('error.loadFailed')
                : t('error.loadFailedHttp', { status: state.status })
            }
            hint={
              <span className={m('config-error-hint')}>
                {state.error ? <span>{state.error}</span> : null}
                {state.status === 0 && source === 'backend' ? (
                  <span>{t('error.checkBackend', { base: apiBase || t('error.defaultBase') })}</span>
                ) : null}
                {state.retriesLeft > 0 ? (
                  <span className="ui-loading-inline">
                    <LoadingIndicator size={11} />
                    {t('error.retrying')}
                  </span>
                ) : null}
              </span>
            }
            action={{ label: t('error.retry'), onClick: refetch }}
          />
        ) : source === 'frontend' ? (
          <FrontendSettings
            settings={state.data as Settings}
            onSaved={() => { setFrontendTick(n => n + 1) }}
          />
        ) : (
          <BackendSettings config={state.data as BackendConfig} />
        )}
      </div>
    </section>
  )
}

/** Placeholder for the config surface: the summary rows first, then a
 *  code-block ghost where the ConfigViewer mounts, so the panel opens at
 *  the height the loaded config occupies instead of a centred glyph in an
 *  otherwise empty page. */
function ConfigSkeleton(): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={m('config-summary')} role="status" aria-label={t('panel.loadingConfig')}>
      <div className={m('config-summary-grid')}>
        {[0, 1, 2, 3].map(i => (
          <div key={i} className={m('config-summary-row')} aria-hidden>
            <Skeleton height={13} width={96} delay={i * 50} />
            <Skeleton height={13} width={128} delay={i * 50 + 30} style={{ marginLeft: 'auto' }} />
          </div>
        ))}
      </div>
      <div className={m('backend-source-head')} aria-hidden>
        <Skeleton height={10} width={120} delay={200} />
        <Skeleton height={10} width={180} delay={230} />
      </div>
      <div aria-hidden style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '16px 18px' }}>
        {[92, 78, 86, 64, 90, 52].map((w, i) => (
          <Skeleton key={w} height={11} width={`${w}%`} delay={260 + i * 40} />
        ))}
      </div>
    </div>
  )
}

interface BackendConfig {
  agent?: { runtime?: string }
  defaults?: { tts?: { primary?: string } }
  api?: { port?: number }
  /** Session → persona-id bindings (config schema: z.record(string, string)). */
  personas?: Record<string, string>
}

/** The backend config as the same structured surface, read-only: defaults,
 *  service rows, providers/MCP pills and the session→persona bindings first;
 *  the raw document stays available under 高级. */
function BackendSettings({ config }: { config: BackendConfig }): React.JSX.Element {
  const t = useT(NS)
  const personaRows = Object.entries(config.personas ?? {})
  return (
    <div className={m('config-form')}>
      <FormSection title={t('backend.defaultsTitle')} hint={t('backend.defaultsHint')}>
        <FormRow label="TTS Engine">
          <code className={m('config-form-code')}>{config.defaults?.tts?.primary ?? '—'}</code>
        </FormRow>
      </FormSection>

      <FormSection title={t('backend.serviceTitle')} hint={t('backend.serviceHint')}>
        <FormRow label={t('backend.apiPort')}>
          <code className={m('config-form-code')}>{String(config.api?.port ?? '—')}</code>
        </FormRow>
        <FormRow label={t('backend.agentRuntime')}>
          <code className={m('config-form-code')}>{config.agent?.runtime ?? 'dsh'}</code>
        </FormRow>
      </FormSection>

      <FormSection title={t('backend.personaTitle')} hint={t('backend.personaHint')}>
        {personaRows.length === 0 ? (
          <FormRow label={t('backend.personaBinding')}><span className={m('config-form-code')}>—</span></FormRow>
        ) : (
          personaRows.map(([sessionId, personaId]) => (
            <FormRow key={sessionId} label={sessionId}>
              <code className={m('config-form-code')}>{personaId}</code>
            </FormRow>
          ))
        )}
      </FormSection>
    </div>
  )
}
