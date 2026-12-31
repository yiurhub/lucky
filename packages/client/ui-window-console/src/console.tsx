// Settings window root.
//
// Two switchable navigation layouts (Appearance → 导航布局):
//   'side' — macOS-style left sidebar: an Apple-ID-style profile banner
//            (the Home anchor) above a plain-icon page list. Collapsible
//            to an icon-only rail via the foot button / Appearance pref.
//   'top'  — the classic top capsule bar: a home chip on the left and a
//            row of icon tabs on the right.
// The console's shared window frame draws the standard Titlebar, so the inner
// WindowShell keeps its own titlebar suppressed via `showTitlebar={false}`.
//
// Panels + nav items are registry-driven (../settings/panels); adding a
// panel is one entry there, not an edit here.

import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useHealth, useInit, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import type { ToastMsg } from '@lucky/client-runtime/core/types.js'
import { useHealthProbe } from '@lucky/client-runtime/core/health/use-health-probe.js'
import { WindowShell } from '@lucky/ui-window/window-shell.js'
import { EmptyState, type IconName } from '@lucky/ui-primitives'
import { HeartbeatDot } from '@lucky/ui-components/heartbeat-dot.js'
import { Icon } from '@lucky/ui-primitives'
import { ConnectionIndicator, IconPanelLeftOutlineRegular, type ConnectionIndicatorState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ToastItem } from '@lucky/ui-components/toast.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { pages } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { HOME_PAGE, PanelActivationProvider, prefetchPanel, renderPanel, type Page } from '@lucky/ui-settings/panels.js'
import { prefetchConsoleVendors } from '@lucky/ui-settings/prefetch-vendors.js'
import { useAppearance } from '@lucky/ui-settings/appearance.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS, t as translate } from './locales.js'

/** dsh's connection pill: a retry attempt stays visible for a beat, and a
 *  recovery confirms for two seconds before the pill fades out. */
const CONNECTING_MIN_VISIBLE_MS = 800
const RECOVERY_CONFIRMATION_MS = 2000

// Per-panel error boundary — one panel's runtime error renders an inline
// retry card instead of unmounting the whole settings window (previously any
// panel crash, e.g. the theme page's missing-provider throw, white-screened
// the entire window).
/** Suspense placeholder for a panel's lazy chunk. The chunk fetch only
 *  starts when the panel first renders, so a cold click (no hover prefetch)
 *  would otherwise paint an empty panel area. The nav registry already knows
 *  the page's label, so the frame shows the title it is about to fill. */
function PanelChunkFallback({ label }: { label: string }): React.JSX.Element {
  const t = useT(NS)
  return (
    <section className="panel-page" role="status" aria-label={t('fallback.aria', { label })}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{label}</h3>
        </div>
      </header>
      <EmptyState variant="loading" title={t('loading')} />
    </section>
  )
}

class PanelBoundary extends Component<{ children: ReactNode; label: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="settings-panel-error">
          <span>{translate('panel.error', { label: this.props.label })}</span>
          <button type="button" onClick={() => { this.setState({ failed: false }) }}>
            {translate('panel.retry')}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export function Settings(): React.JSX.Element {
  const t = useT(NS)
  useInit()
  useHealthProbe()
  const [personasState] = usePersonas()
  const [uiState, dispatchUI] = useUI()
  const [healthState] = useHealth()
  // dsh's connection pill contract. The health probe is lucky's connection
  // loop: a probe from offline is the retry attempt; a probe while live is
  // routine and stays silent.
  const settledConnection = useRef<'connected' | 'disconnected'>('disconnected')
  if (healthState.state === 'live' || healthState.state === 'degraded') settledConnection.current = 'connected'
  else if (healthState.state === 'offline' && healthState.lastCheckedAt !== null) settledConnection.current = 'disconnected'
  const connectionState = healthState.state === 'probing' && settledConnection.current === 'disconnected'
    ? 'connecting'
    : settledConnection.current
  const previousConnection = useRef(connectionState)
  const connectingShownAt = useRef<number | undefined>(undefined)
  const [holdConnecting, setHoldConnecting] = useState(false)
  const [showRecovery, setShowRecovery] = useState(false)
  useLayoutEffect(() => {
    const previous = previousConnection.current
    previousConnection.current = connectionState
    if (connectionState !== 'connected') {
      setShowRecovery(false)
      return
    }
    if (previous !== 'disconnected' && previous !== 'connecting') return
    setShowRecovery(true)
  }, [connectionState])
  useLayoutEffect(() => {
    // The confirmation window starts when the recovered pill becomes visible,
    // which the connecting hold can delay past the transition.
    if (!showRecovery || holdConnecting) return
    const timeout = window.setTimeout(() => { setShowRecovery(false) }, RECOVERY_CONFIRMATION_MS)
    return () => { window.clearTimeout(timeout) }
  }, [showRecovery, holdConnecting])
  useLayoutEffect(() => {
    if (connectionState === 'connecting') {
      connectingShownAt.current = Date.now()
      return
    }
    const shownAt = connectingShownAt.current
    if (shownAt === undefined) return
    connectingShownAt.current = undefined
    const remaining = CONNECTING_MIN_VISIBLE_MS - (Date.now() - shownAt)
    if (remaining <= 0) return
    setHoldConnecting(true)
    const timeout = window.setTimeout(() => { setHoldConnecting(false) }, remaining)
    return () => {
      window.clearTimeout(timeout)
      setHoldConnecting(false)
    }
  }, [connectionState])
  let connectionIndicator: ConnectionIndicatorState | undefined
  if (healthState.lastCheckedAt !== null) {
    if (connectionState === 'connecting' || holdConnecting) connectionIndicator = 'connecting'
    else if (connectionState === 'disconnected') connectionIndicator = 'disconnected'
    else if (showRecovery) connectionIndicator = 'recovered'
  }
  const [page, setPage] = useState<Page>(HOME_PAGE)
  // Nav order is the page registry's; a plugin page slots in at its `order`.
  const rows = useRegistry(pages)
  // A selected page can vanish (its plugin unregistered); fall back home.
  const active = rows.some(r => r.id === page) ? page : HOME_PAGE
  // Pre-fetch the home panel's chunk on mount so the very first paint is
  // instant (the home tab renders immediately on console open).
  useEffect(() => {
    prefetchPanel(HOME_PAGE)
    // Then background-warm the SHARED vendor chunks (CodeMirror / recharts /
    // highlight / diff2html) on idle. These are global shared deps (loaded
    // once, reused by every panel); warming them after first paint makes any
    // panel's first open instant without blocking the home render or hitting
    // the pet window (separate entry). This is the root fix for "first panel
    // open white-screens" given modulePreload is off.
    const run = (): void => { prefetchConsoleVendors() }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback
    if (ric) ric(run, { timeout: 2000 })
    else window.setTimeout(run, 800)
  }, [])
  // Stable navigator — the memoized panels skip re-rendering when the shell
  // re-renders for unrelated reasons (toasts, settings echoes).
  const navigate = useCallback((p: Page) => { setPage(p) }, [])
  // Keep-alive: every visited panel stays mounted (hidden) so switching back
  // doesn't remount it (replaying animations, refetching, losing state).
  const [visited, setVisited] = useState<Set<Page>>(() => new Set([active]))
  useEffect(() => {
    setVisited((prev) => {
      if (prev.has(active)) return prev
      const next = new Set(prev)
      next.add(active)
      return next
    })
  }, [active])
  // Track which panels have finished their first paint. CSS entrance
  // animations (reg-card-in, ui-section-in, shell-rise) replay when an
  // element returns from display:none; marking the panel .is-cached after
  // its first show lets CSS disable them on redisplay so switching back is
  // instant with no re-animation.
  const [shown, setShown] = useState<Set<Page>>(() => new Set([active]))
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(prev => (prev.has(active) ? prev : new Set(prev).add(active)))
    }, 800)
    return () => { clearTimeout(t) }
  }, [active])
  const { navMode, collapsed, setCollapsed } = useAppearance()
  /** Collapsed rail: right-click the avatar to flash the expand icon. */
  const [expandHint, setExpandHint] = useState(false)

  // Each OS window is its own renderer process with its own `bus`, so a
  // settings panel's `bus.emit('ui:toast', ...)` would vanish without a
  // listener here. Mirrors the pet window's host in app.tsx - routes bus
  // toasts into this window's UI store, rendered by the stack below.
  useEffect(() => {
    return bus.on('ui:toast', (t) => {
      if (typeof t === 'string') {
        dispatchUI({ type: 'toast', text: t, durationMs: 3000 })
      } else if (t && typeof t === 'object') {
        const obj = t as {
          text?: string
          durationMs?: number
          onRetry?: () => void
          id?: string
          kind?: string
          summary?: string
        }
        dispatchUI({
          type: 'toast',
          text: obj.text ?? '',
          durationMs: obj.durationMs ?? 5000,
          onRetry: obj.onRetry,
          ...(obj.id ? { id: obj.id } : {}),
          ...(obj.kind ? { kind: obj.kind as ToastMsg['kind'] } : {}),
          ...(obj.summary ? { summary: obj.summary } : {}),
        })
      }
    })
  }, [dispatchUI])

  // Profile banner reads straight from the persona + settings stores —
  // no IPC, always live. It doubles as the Home anchor (click → 通用).
  const personaName = personasState.current?.name ?? '—'
  const personaAvatar = personasState.current?.avatar
  const personaInitial = personaName.charAt(0).toUpperCase()
  const sessionId = uiState.settings?.sessionId ?? '—'
  const hasModel = personasState.hasModel
  const isLive = personaName !== '—' && sessionId !== '—'
  const homeTitle = t('home.title', { persona: personaName, session: sessionId })
  const navItems = rows.filter(r => r.id !== HOME_PAGE && r.value.placement !== 'bottom')
  const bottomItems = rows.filter(r => r.value.placement === 'bottom')
  const sideNavItem = (p: (typeof rows)[number]): React.JSX.Element => {
    const isActive = active === p.id
    return (
      <button
        key={p.id}
        type="button"
        role="tab"
        aria-selected={isActive}
        title={p.value.label}
        className={`settings-item${isActive ? ' is-active' : ''}`}
        onClick={() => { setPage(p.id) }}
        onMouseEnter={() => { prefetchPanel(p.id) }}
        data-no-drag
      >
        <span className="settings-item-icon" aria-hidden>
          <Icon name={p.value.icon as IconName} size={16} />
        </span>
        <span className="settings-item-label">{p.value.label}</span>
      </button>
    )
  }
  const topNavItem = (p: (typeof rows)[number]): React.JSX.Element => {
    const isActive = active === p.id
    return (
      <button
        key={p.id}
        type="button"
        role="tab"
        aria-selected={isActive}
        title={p.value.label}
        aria-label={p.value.label}
        className={`settings-tab${isActive ? ' is-active' : ''}`}
        onClick={() => { setPage(p.id) }}
        onMouseEnter={() => { prefetchPanel(p.id) }}
        data-no-drag
      >
        <Icon name={p.value.icon as IconName} size={15} />
      </button>
    )
  }

  return (
    <WindowShell
      onClose={() => { window.close() }}
      showTitlebar={false}
      className="settings-shell"
      bodyClassName={`settings-frame is-${navMode}`}
    >
      {navMode === 'side' ? (
        <aside className={`settings-side${collapsed ? ' is-collapsed' : ''}`}>
          {/* Rail head — one capsule: the Home banner and the circular
              collapse toggle (dsh logoRow look). Collapsed, a right-click
              swaps the avatar for the expand icon; clicking it then expands
              the rail persistently (plain clicks keep the normal switch). */}
          <div
            className={`settings-side-head${active === HOME_PAGE ? ' is-active' : ''}${expandHint ? ' show-expand' : ''}`}
            onContextMenu={(e) => {
              if (!collapsed) return
              e.preventDefault()
              setExpandHint(v => !v)
            }}
            onMouseLeave={() => { setExpandHint(false) }}
          >
            <button
              type="button"
              className="settings-id"
              onClick={() => {
                // Collapsed + revealed expand affordance: this click expands
                // instead of navigating (matches the label/title).
                if (collapsed && expandHint) {
                  setExpandHint(false)
                  setCollapsed(false)
                  return
                }
                setPage(HOME_PAGE)
              }}
              onMouseEnter={() => { prefetchPanel(HOME_PAGE) }}
              aria-label={collapsed ? (expandHint ? t('home.expandSidebar') : t('home.general')) : t('home.general')}
              title={collapsed ? (expandHint ? t('home.expandSidebar') : homeTitle) : homeTitle}
              aria-pressed={active === HOME_PAGE}
            >
              <span className="settings-id-avatar" aria-hidden>
                {personaAvatar ? (
                  <img className="persona-avatar-img" src={personaAvatar} alt="" />
                ) : (
                  <span>{personaInitial}</span>
                )}
                <HeartbeatDot className="settings-id-dot" showTitle={false} />
              </span>
              <span
                className="settings-id-expand"
                onClick={(e) => {
                  e.stopPropagation()
                  setExpandHint(false)
                  if (collapsed) setCollapsed(false)
                }}
                aria-hidden
              >
                <IconPanelLeftOutlineRegular size={16} />
              </span>
              <span className="settings-id-meta">
                <span className="settings-id-name">
                  {personaName}
                  {personasState.current !== null && hasModel === false && isLive ? (
                    <span className="settings-id-warn" title={t('live2d.missingModel')}>
                      !
                    </span>
                  ) : null}
                </span>
                <span className="settings-id-sub">{t('home.session', { session: sessionId })}</span>
              </span>
            </button>

            {!collapsed ? (
              <button
                type="button"
                className="settings-side-toggle"
                onClick={() => { setCollapsed(!collapsed) }}
                title={t('sidebar.collapse')}
                aria-label={t('sidebar.collapse')}
                aria-pressed={false}
              >
                <IconPanelLeftOutlineRegular size={16} />
              </button>
            ) : null}
          </div>

          {/* Page list — plain icon + label, aceternity-style. */}
          <nav className="settings-menu" role="tablist" aria-label={t('nav.settings')}>
            {navItems.map(sideNavItem)}
          </nav>
          {bottomItems.length === 0 ? null : (
            <div className="settings-menu-foot" role="tablist" aria-label={t('nav.plugins')}>
              {bottomItems.map(sideNavItem)}
            </div>
          )}
          {!collapsed && connectionIndicator !== undefined ? (
            <div className="settings-side-health">
              <ConnectionIndicator
                state={connectionIndicator}
                disconnectedLabel={t('connection.disconnected')}
                connectingLabel={t('connection.connecting')}
                recoveredLabel={t('connection.recovered')}
                reconnectActionLabel={t('connection.reconnectAction')}
                restartActionLabel={t('connection.restartAction')}
                onReconnect={() => { location.reload() }}
              />
            </div>
          ) : null}
        </aside>
      ) : (
        <header className="settings-top">
          {/* Home chip — compact persona anchor on the left. */}
          <button
            type="button"
            className={`settings-id settings-id--chip${active === HOME_PAGE ? ' is-active' : ''}`}
            onClick={() => { setPage(HOME_PAGE) }}
            onMouseEnter={() => { prefetchPanel(HOME_PAGE) }}
            aria-label={t('home.general')}
            title={homeTitle}
            aria-pressed={active === HOME_PAGE}
          >
            <span className="settings-id-avatar" aria-hidden>
              {personaAvatar ? (
                <img className="persona-avatar-img" src={personaAvatar} alt="" />
              ) : (
                <span>{personaInitial}</span>
              )}
              <HeartbeatDot className="settings-id-dot" showTitle={false} />
            </span>
            <span className="settings-id-name">{personaName}</span>
          </button>

          {/* Top capsule — row of icon tabs, with the bottom-placement page
              pinned at the end of the capsule. */}
          <nav className="settings-tabs" role="tablist" aria-label={t('nav.settings')}>
            {navItems.map(topNavItem)}
            {bottomItems.length === 0 ? null : <span className="settings-tab-sep" aria-hidden />}
            {bottomItems.map(topNavItem)}
          </nav>
        </header>
      )}

      <div className="settings-main">
        {rows.map((p) => {
          const isActive = active === p.id
          if (!visited.has(p.id)) return null
          // Each panel gets its own Suspense so a first-visit lazy load
          // doesn't unmount the others; inactive ones are hidden, not
          // unmounted, so their state + animations survive a switch.
          return (
            <div
              key={p.id}
              className={`settings-panel-scroll${shown.has(p.id) ? ' is-cached' : ''}`}
              style={isActive ? undefined : { display: 'none' }}
            >
              <PanelBoundary label={p.value.label}>
                <PanelActivationProvider active={isActive}>
                  <Suspense fallback={<PanelChunkFallback label={p.value.label} />}>{renderPanel(p.id, navigate)}</Suspense>
                </PanelActivationProvider>
              </PanelBoundary>
            </div>
          )
        })}
      </div>

      {/* Toasts — portalled to the body, where the modals are: the dialog
          backdrop is a body-level fixed layer at z 1000, and a toast left
          inside this window's tree stacks against whatever context the window
          happens to create, so it painted UNDER the mask it was announcing
          against. At the body level the stack's own 1100 wins, the same way
          `.ui-dropdown-panel`'s does. */}
      {createPortal(
        <div className="toast-stack toast-stack--window">
          {uiState.toasts.map(t => (
            <ToastItem
              key={t.id}
              toast={t}
              fading={uiState.toastFading.has(t.id)}
              onFadeOut={(id) => { dispatchUI({ type: 'mark-toast-fading', id }) }}
              onRemove={(id) => { dispatchUI({ type: 'dismiss-toast', id }) }}
            />
          ))}
        </div>,
        document.body,
      )}
    </WindowShell>
  )
}
