// Config (配置) panel — read-only viewer for BOTH:
//   - the frontend `~/.lucky/live2d-config.json` (the renderer's own
//     settings, exposed via `getSettings()`), and
//   - the backend `~/.lucky/config.json` (the agent's live config, via
//     `exportConfig()`).
//
// Both are read-only here; editing happens by hand-editing the files
// (the mtime watcher reloads the frontend; the backend reloads on save).
// A segmented switch at the top flips between the two sources so both
// live in one panel without doubling the chrome. Each source runs its
// own load state machine — the backend binds its port after init, so a
// status-0 read backs off and re-probes before surfacing as an error.

import { useEffect, useState } from 'react'
import type { BackendEnvelope } from '@lucky/contracts/types.js'
import { Button, EmptyState, Skeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { ConfigViewer } from '@lucky/ui-primitives/config-viewer.js'
import { useUIActions } from '@lucky/client-runtime/stores/index.js'
import css from './backend-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { getSettings } from '@lucky/client-runtime/stores/index.js'
import { getApiBaseUrl } from '@lucky/client-runtime/apis/base.js'
import { exportConfig } from '@lucky/client-runtime/apis/config.js'

const m = makeScoped(css)

type Source = 'frontend' | 'backend'

/** Per-source load state; error keeps the envelope status so the copy can
 *  tell "backend not reachable yet" (0) apart from an HTTP failure. */
type SourceState =
  | { phase: 'loading' }
  | { phase: 'ok'; data: unknown }
  | { phase: 'error'; status: number; error: string; retriesLeft: number }

const FILES: Record<Source, { path: string; title: string; hint: string }> = {
  frontend: {
    path: '~/.lucky/live2d-config.json',
    title: '前端 Live2D 配置',
    hint: '桌面客户端自身设置 · 改动 mtime 自动重载',
  },
  backend: {
    path: '~/.lucky/config.json',
    title: '后端 Config',
    hint: '只读视图 · 编辑请直接修改 config.json（mtime 自动重载）',
  },
}

/** Connectivity failures re-probe on this backoff before handing retry to the user. */
const BACKOFF_MS = [2000, 4000, 8000]

export function BackendPanel(): React.JSX.Element {
  const [source, setSource] = useState<Source>('frontend')
  const [frontend, setFrontend] = useState<SourceState>({ phase: 'loading' })
  const [backend, setBackend] = useState<SourceState>({ phase: 'loading' })
  const [frontendTick, setFrontendTick] = useState(0)
  const [backendTick, setBackendTick] = useState(0)
  const { toast } = useUIActions()
  // The backend's address as THIS window resolves it — the hint below names
  // where it looked, so a changed port is visible instead of guessed at.
  const [apiBase, setApiBase] = useState('')
  useEffect(() => {
    void getApiBaseUrl().then(setApiBase).catch(() => undefined)
  }, [])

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
  const meta = FILES[source]
  const fileForDownload = `lucky-${source === 'frontend' ? 'live2d' : 'backend'}-config.json`

  function downloadJson(): void {
    if (state.phase !== 'ok') return
    const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileForDownload
    a.click()
    URL.revokeObjectURL(url)
  }

  function copyPath(): void {
    void navigator.clipboard.writeText(meta.path)
    toast('已复制路径')
  }

  /** Manual retry — re-runs the active source's load from scratch. */
  function refetch(): void {
    if (source === 'frontend') {
      setFrontend({ phase: 'loading' })
      setFrontendTick(n => n + 1)
    } else {
      setBackend({ phase: 'loading' })
      setBackendTick(n => n + 1)
    }
  }

  return (
    // No wrapping Card — flat page: header row + viewer on canvas.
    <section className="panel-page">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>配置</h3>
          <span className={m('panel-page-sub config-switch')} role="tablist" aria-label="配置来源">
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
              前端 Live2D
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
              后端 Config
            </span>
          </span>
        </div>
        <div className="panel-page-actions">
          <Button variant="ghost" onClick={downloadJson} disabled={state.phase !== 'ok'}>
            ↗ 导出 JSON
          </Button>
        </div>
      </header>
      <div className={m(`backend-config is-${source}`)}>
        <div className={m('backend-file-path')}>
          <span className={m('backend-file-path-icon')} aria-hidden />
          <span className={m('backend-file-path-text')}>{meta.path}</span>
          <span className={m('backend-file-path-tag')}>live</span>
          <button
            type="button"
            className={m('backend-file-copy')}
            aria-label="复制路径"
            title="复制路径"
            onClick={copyPath}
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
                  ? '无法连接后端'
                  : '加载失败'
                : `加载失败 · HTTP ${state.status}`
            }
            hint={
              <span className={m('config-error-hint')}>
                {state.error ? <span>{state.error}</span> : null}
                {state.status === 0 && source === 'backend' ? (
                  <span>检查后端 {apiBase || '地址'} 是否正在运行</span>
                ) : null}
                {state.retriesLeft > 0 ? <span>正在自动重试…</span> : null}
              </span>
            }
            action={{ label: '重试', onClick: refetch }}
          />
        ) : (
          <>
            {source === 'backend' ? <SummaryCard config={state.data as BackendConfig} /> : null}
            <div className={m('backend-source-head')}>
              <span className={m('backend-source-eyebrow')}>{meta.title}</span>
              <span className={m('backend-source-hint')}>{meta.hint}</span>
            </div>
            <div className={m('backend-source-body')}>
              <ConfigViewer value={state.data} collapsed={1} />
            </div>
          </>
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
  return (
    <div className={m('config-summary')} role="status" aria-label="加载配置">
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
  models?: { providers?: Record<string, unknown> }
  defaults?: { model?: { primary?: string }; tts?: { primary?: string } }
  api?: { port?: number }
  mcpServers?: Record<string, unknown>
  /** Session → persona-id bindings (config schema: z.record(string, string)). */
  personas?: Record<string, string>
}

function SummaryCard({ config }: { config: BackendConfig }): React.JSX.Element {
  const providers = Object.keys(config.models?.providers ?? {})
  const mcpIds = Object.keys(config.mcpServers ?? {})
  const personaRows = Object.entries(config.personas ?? {})

  return (
    <div className={m('config-summary')}>
      <div className={m('config-summary-grid')}>
        <SummaryRow label="Primary Model" value={config.defaults?.model?.primary ?? '—'} mono />
        <SummaryRow label="TTS Engine" value={config.defaults?.tts?.primary ?? '—'} mono />
        <SummaryRow label="API Port" value={String(config.api?.port ?? '—')} mono />
        <SummaryRow
          label="Providers"
          value={
            providers.length === 0 ? (
              '—'
            ) : (
              <span className={m('summary-pills')}>
                {providers.map(p => (
                  <span key={p} className={m('summary-pill')}>
                    {p}
                  </span>
                ))}
              </span>
            )
          }
        />
        <SummaryRow label="MCP Servers" value={mcpIds.length === 0 ? '—' : String(mcpIds.length)} mono />
        <SummaryRow
          label="Persona Bindings"
          value={
            personaRows.length === 0 ? (
              '—'
            ) : (
              <span className={m('summary-pills')}>
                {personaRows.map(([sessionId, personaId]) => (
                  <span key={sessionId} className={m('summary-pill')}>
                    <span className={m('summary-pill-key')}>{sessionId}</span>
                    <span className={m('summary-pill-arrow')} aria-hidden>
                      →
                    </span>
                    <span className={m('summary-pill-name')}>{personaId}</span>
                  </span>
                ))}
              </span>
            )
          }
        />
      </div>
    </div>
  )
}

function SummaryRow({
  label,
  value,
  mono,
}: {
  label: string
  value: React.ReactNode
  mono?: boolean
}): React.JSX.Element {
  return (
    <div className={m('config-summary-row')}>
      <div className={m('config-summary-label')}>{label}</div>
      <div className={m(`config-summary-val${mono ? ' is-mono' : ''}`)}>{value}</div>
    </div>
  )
}
