import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, EmptyState, Button, AdaptiveGridSkeleton, Modal, RefreshButton, TextInput, LoadingIndicator } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { connectEvents } from '@lucky/client-runtime/core/api-client.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { McpAddModal, type McpAddPayload } from './mcp-add'
import { HubSearch } from './hub-search'
import { ListArtwork } from './list-artwork'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay } from '@lucky/ui-settings/tools/shared.js'
import {
  addMcpServer,
  authenticateMcpServer,
  listMcpServers,
  refreshMcpServers,
  removeMcpServer,
  toggleMcpServer,
  updateMcpServer,
} from '@lucky/client-runtime/apis/mcp.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

/** Action failures stay on a toast — a rejected toggle/remove/authorize must
 *  not replace the whole list with an error page. */
function toastError(text: string): void {
  bus.emit('ui:toast', { text, durationMs: 5000 })
}

// `source` discriminates entries configured through this tab (toggleable,
// removable) from servers an installed agent plugin registered. Plugin rows
// are read-only in the UI: their toggle / remove affordances are hidden and
// the card body stays inert.
interface McpServer {
  id: string
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  auth?: string
  status: string
  toolCount: number
  lastError?: string
  /** The endpoint answered 401/403, or the entry is parked on OAuth — the
   *  card offers the authorization flow instead of a dead end. */
  needsAuth?: boolean
  /** Engine-reported OAuth attempt phase while one exists. */
  authPhase?: string
  enabled: boolean
  source?: 'settings' | 'plugin'
}
interface McpTestFlash {
  ok: boolean
  at: number
}
// Single discriminated union covers all three modal states — closed / add /
// amend / inspect. Replaces three nullable useState slots + the OR-chain in
// `open={…}` and the triple-clear in `onClose`.
type McpModalState =
  | { kind: 'closed' }
  | { kind: 'add' }
  | { kind: 'amend'; payload: McpAddPayload }
  | { kind: 'inspect'; payload: McpAddPayload }

export function McpTab({ hidden }: { hidden?: boolean }): React.JSX.Element {
  const t = useT(NS)
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<McpModalState>({ kind: 'closed' })
  const [refreshing, setRefreshing] = useState(false)
  // Per-id locks, never one shared slot: a single hung row must not disable
  // the same affordance on every other row. `authorizing` lasts until the
  // engine reports the attempt's outcome on the event stream.
  const [authorizing, setAuthorizing] = useState<Set<string>>(new Set())
  // Mirrors `authorizing` for the event handler, which reads it without a
  // render-time closure.
  const authorizingRef = useRef(new Set<string>())
  const [flash, setFlash] = useState<Record<string, McpTestFlash | undefined>>({})
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  const [toggling, setToggling] = useState<Set<string>>(new Set())

  /** Add/remove one row from the authorization wait set (state + ref). */
  function markAuthorizing(id: string, on: boolean): void {
    if (on) authorizingRef.current.add(id)
    else authorizingRef.current.delete(id)
    setAuthorizing(new Set(authorizingRef.current))
  }

  /** Transient verdict painted over a card. The pill fades itself out ~1.5s
   *  after `at`, and a newer flash for the same row takes the slot over. */
  function flashFor(id: string, verdict: Omit<McpTestFlash, 'at'>): void {
    setFlash(prev => ({ ...prev, [id]: { ...verdict, at: Date.now() } }))
    window.setTimeout(() => {
      setFlash((prev) => {
        const cur = prev[id]
        if (!cur || Date.now() - cur.at < 1500) return prev
        const next = { ...prev }
        Reflect.deleteProperty(next, id)
        return next
      })
    }, 1600)
  }
  // True while HubSearch is showing registry hit rows — the SERVERS list
  // below steps aside so the results replace it, and returns once the
  // query is cleared.
  const [installOpen, setInstallOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)
  const firstLoad = servers === null

  const fetchFast = async (): Promise<McpServer[]> => {
    try {
      const list = await listMcpServers()
      const mapped: McpServer[] = Array.isArray(list) ? list : []
      setServers(mapped)
      setLoadError(null)
      // The engine's rows are the authority on an authorization attempt: the
      // park clearing means it succeeded, an engine-reported failure ends the
      // wait too. No timers — every transition arrives on mcp.status-changed.
      for (const s of mapped) {
        if (!authorizingRef.current.has(s.id)) continue
        if (!s.needsAuth) {
          markAuthorizing(s.id, false)
          flashFor(s.id, { ok: true })
        } else if (s.authPhase === 'failed' || s.authPhase === 'cancelled') {
          markAuthorizing(s.id, false)
          flashFor(s.id, { ok: false })
        }
      }
      return mapped
    } catch (e) {
      if (servers === null) setLoadError(localizedError(e))
      return []
    }
  }
  const fetchFresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      const list = await refreshMcpServers()
      setServers(Array.isArray(list) ? list : [])
      setLoadError(null)
    } catch (e) {
      setLoadError(localizedError(e))
    } finally {
      setRefreshing(false)
    }
  }
  // Live status comes from the agent layer's manager, so the first paint
  // reads it directly; the refresh button is the explicit rebuild action.
  useEffect(() => {
    void fetchFast()
  }, [])
  useRefreshOnActivate(() => { void fetchFast() })
  // The backend relays the agent manager's own status stream as
  // `mcp.status-changed` (every status flip, authorization phase and entry
  // change) plus `mcp.enabled-changed` on a toggle. A toggle patch rides the
  // frame itself; status changes refetch (coalesced) so bursts settle once.
  useEffect(() => {
    let timer: number | undefined
    return connectEvents(
      (event, payload) => {
        if (event === 'mcp.enabled-changed') {
          const { id, enabled } = (payload ?? {}) as { id?: unknown; enabled?: unknown }
          if (typeof id === 'string' && typeof enabled === 'boolean') {
            setServers(prev => (prev === null ? prev : prev.map(s => (s.id === id ? { ...s, enabled } : s))))
          }
          return
        }
        if (event !== 'mcp.status-changed') return
        if (timer !== undefined) return
        timer = window.setTimeout(() => {
          timer = undefined
          void fetchFast()
        }, 120)
      },
      () => {},
    )
  }, [])
  async function toggle(id: string, enabled: boolean): Promise<void> {
    setToggling(prev => new Set(prev).add(id))
    try {
      // No pre-flight probe: enabling an entry only flips the agent layer's
      // switch, and a probe here would open a second client connection for a
      // server the manager is already mounting. Its status stream reports the
      // outcome.
      // Optimistic flip + toggle, then re-read the list so the new live
      // status (connected / error) lands. Without this fetchFast the
      // optimistic enabled flip reads as IDLE-status-while-ON (cached
      // status only refreshes on the next refetch).
      setServers(prev => (prev ?? []).map(s => (s.id === id ? { ...s, enabled } : s)))
      const r = await toggleMcpServer(id, enabled)
      if (!r.ok) throw new Error(r.error ?? t('mcp.backendUnreachable'))
      void fetchFast()
    } catch (e) {
      // Toggle threw after the optimistic flip — revert.
      setServers(prev => (prev ?? []).map(s => (s.id === id ? { ...s, enabled: !enabled } : s)))
      toastError(t('common.toggleFailed', { message: localizedError(e) }))
    } finally {
      window.setTimeout(() => {
        setToggling((prev) => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }, 220)
    }
  }
  /** Payload union → the add/update request body (transport-tagged). auth
   *  rides along: PUT replaces the whole spec, so dropping it would strip
   *  a hub-installed `auth: 'oauth'` marker from the entry. */
  function toBody(
    payload: McpAddPayload,
  ):
    | { name: string; command: string; args: string[]; env?: Record<string, string> }
    | { name: string; url: string; headers?: Record<string, string>; auth?: 'oauth' } {
    return 'command' in payload
      ? { name: payload.name, command: payload.command, args: payload.args, env: payload.env }
      : {
        name: payload.name,
        url: payload.url,
        ...(payload.auth ? { auth: payload.auth } : {}),
        ...(payload.headers ? { headers: payload.headers } : {}),
      }
  }
  /** Write paths arrive as the main process's BackendResult envelope —
   *  unwrap it so both the HTTP failure (`{ok:false,status,error}` — a
   *  rolled-back remote add/amend surfaces here) and the "saved but
   *  connect probe failed" route body (`data.status === 'error'`, stdio)
   *  reach the modal's inline error. A parked (auth: oauth) entry is
   *  `data.status === 'error'` too but nothing failed: it saved and waits
   *  for the authorization flow, so it closes the modal as a success. */
  function unwrap(
    r: NonNullable<Awaited<ReturnType<typeof addMcpServer>>>,
    savedMsg: string,
  ): { ok: boolean; error?: string } {
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` }
    if (r.data.needsAuth) return { ok: true }
    if (r.data.status === 'error') return { ok: false, error: r.data.error ?? savedMsg }
    return { ok: true }
  }
  async function add(payload: McpAddPayload): Promise<{ ok: boolean; error?: string }> {
    // The backend connects before returning — that handshake is the only
    // one. A remote entry whose handshake fails is rolled back server-side
    // (nothing lands on disk) and arrives as an HTTP error; stdio saves
    // either way and surfaces as data.status='error'. A null return means
    // the IPC layer rejected the request (network down, 409 duplicate).
    const r = await addMcpServer(toBody(payload))
    void fetchFast()
    if (!r.ok && r.status === 0) return { ok: false, error: t('mcp.backendUnreachableHint') }
    return unwrap(r, t('mcp.savedButConnectFailed'))
  }
  async function amend(id: string, payload: McpAddPayload): Promise<{ ok: boolean; error?: string }> {
    // Same single-handshake contract as `add`; a failed remote amend
    // restores the previous manifest server-side and arrives as an HTTP
    // error. A stdio spec that can't connect saves with status='error'
    // and we forward that to the modal so the user can edit again.
    const r = await updateMcpServer(id, toBody(payload))
    void fetchFast()
    if (!r.ok && r.status === 0) return { ok: false, error: t('mcp.backendUnreachableHint') }
    return unwrap(r, t('mcp.updatedButReconnectFailed'))
  }
  function remove(id: string): void {
    if (removing.has(id)) return
    setRemoving(prev => new Set(prev).add(id))
    window.setTimeout(() => {
      void removeMcpServer(id)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
          await fetchFresh()
        })
        .catch((e: unknown) => { toastError(t('mcp.removeFailed', { message: localizedError(e) })) })
        .finally(() => {
          setRemoving((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        })
    }, 280)
  }
  /** Start the agent layer's OAuth flow for a parked server. The attempt's
   *  progress arrives on `mcp.status-changed`; a second click stops watching
   *  (the browser flow itself keeps running on the host). */
  async function authorize(id: string): Promise<void> {
    if (authorizingRef.current.has(id)) {
      markAuthorizing(id, false)
      return
    }
    markAuthorizing(id, true)
    try {
      const r = await authenticateMcpServer(id)
      if (!r.ok && r.status === 0) {
        markAuthorizing(id, false)
        toastError(t('mcp.backendUnreachableHint'))
        return
      }
      if (!r.ok) {
        markAuthorizing(id, false)
        toastError(r.error ?? t('mcp.authorizeStartFailed'))
        return
      }
      // The backend opens the authorization page on the host as soon as the
      // engine publishes its URL (same event stream, no polling) — the panel
      // only watches the attempt's outcome.
      void fetchFast()
    } catch (e) {
      markAuthorizing(id, false)
      toastError(localizedError(e))
    }
  }

  // Registry hits install as servers named after the hit, so the
  // installed server's name is the key HubSearch badges as INSTALLED.
  // Lowercased: the match in HubSearch is case-insensitive.
  const installedKeys = new Set((servers ?? []).map(s => s.name.toLowerCase()))
  const visibleServers = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    const rows = servers ?? []
    return q === '' ? rows : rows.filter(s => `${s.name} ${s.id} ${s.command} ${s.url ?? ''}`.toLowerCase().includes(q))
  }, [servers, deferredFilter])

  /** Server row → the modal payload matching its transport. auth rides
   *  along so an edit of a hub-installed OAuth entry keeps its marker. */
  function payloadOf(s: McpServer): McpAddPayload {
    return s.url
      ? {
        name: s.name,
        url: s.url,
        ...(s.auth === 'oauth' ? { auth: s.auth } : {}),
        ...(s.headers ? { headers: s.headers } : {}),
      }
      : { name: s.name, command: s.command, args: s.args, env: s.env }
  }


  return (
    // No wrapping Card — flat page: header row + search + list on canvas.
    <section className="panel-page panel-page--list" hidden={hidden}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('mcp.title')}</h3>
          <span className="panel-page-sub">
            {refreshing
              ? (
                <span className="ui-loading-inline">
                  <LoadingIndicator size={11} />
                  {t('mcp.restarting')}
                </span>
              )
              : t('mcp.subtitle')}
          </span>
        </div>
        <div className="panel-page-actions">
          <TextInput
            className={m('skills-filter')}
            size="sm"
            clearable
            value={filter}
            onValueChange={setFilter}
            placeholder={t('mcp.filterPlaceholder')}
          />
          <RefreshButton
            label={t('common.refresh')}
            busyLabel={t('common.refreshing')}
            busy={refreshing}
            onClick={() => void fetchFresh()}
          />
          <Button variant="outline" onClick={() => { setMode({ kind: 'add' }) }}>
            <Icon name="plus" size={12} /> {t('mcp.addManual')}
          </Button>
          <Button variant="primary" onClick={() => { setInstallOpen(true) }}>
            <Icon name="plus" size={12} /> {t('common.install')}
          </Button>
        </div>
      </header>

      <div className="skills-installed">
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">{t('mcp.eyebrow')}</span>
          <span className="skills-zone-meta">
            {servers === null
              ? (
                <span className="ui-loading-inline">
                  <LoadingIndicator />
                  {t('common.loading')}
                </span>
              )
              : t('mcp.countOfTotal', { visible: visibleServers.length, total: servers.length })}
          </span>
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title={t('common.loadFailed')}
            hint={loadError}
            action={{ label: t('common.retry'), onClick: () => void fetchFresh() }}
          />
        ) : firstLoad ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={2}
            onSkip={() => { setServers([]) }}
            skipHint={t('common.skipLoading')}
          />
        ) : servers.length === 0 ? (
          <EmptyState
            variant="empty"
            title={t('mcp.emptyTitle')}
            hint={t('mcp.emptyHint')}
          />
        ) : visibleServers.length === 0 ? (
          <EmptyState variant="empty" title={t('mcp.noMatchTitle')} hint={t('common.clearFilterHint')} />
        ) : (
          <div className="hit-list">
            {visibleServers.map((s, i) => (
              <McpCard
                key={s.id}
                server={s}
                delay={i}
                authorizing={authorizing.has(s.id)}
                flash={flash[s.id] ?? null}
                removing={removing.has(s.id)}
                toggling={toggling.has(s.id)}
                onRemove={() => { remove(s.id) }}
                onAuthorize={() => void authorize(s.id)}
                onEdit={() => {
                  setMode({
                    kind: 'amend',
                    payload: payloadOf(s),
                  }) }
                }
                onView={() => {
                  setMode({
                    kind: 'inspect',
                    payload: payloadOf(s),
                  }) }
                }
                onToggle={() => void toggle(s.id, !s.enabled)}
              />
            ))}
          </div>
        )}
      </div>

      <Modal
        open={installOpen}
        title={t('mcp.installTitle')}
        size="lg"
        shellClassName={m('install-modal')}
        hideConfirm
        onOpenChange={() => { setInstallOpen(false) }}
        onConfirm={() => { setInstallOpen(false) }}
      >
        <HubSearch
          kind="mcp"
          installedKeys={installedKeys}
          onInstalled={() => {
            void fetchFast()
            setInstallOpen(false)
          }}
          placeholder={t('mcp.searchPlaceholder')}
        />
      </Modal>
      <McpAddModal
        open={mode.kind !== 'closed'}
        editing={mode.kind === 'amend' || mode.kind === 'inspect' ? mode.payload : null}
        readOnly={mode.kind === 'inspect'}
        existingNames={servers?.map(s => s.id) ?? []}
        onClose={() => { setMode({ kind: 'closed' }) }}
        onSubmit={mode.kind === 'amend' ? p => amend(mode.payload.name, p) : add}
      />
    </section>
  )
}

interface McpCardProps {
  server: McpServer
  delay: number
  /** The OAuth flow for this row is running — its start round-trip plus the
   *  browser callback. */
  authorizing: boolean
  flash: McpTestFlash | null
  removing: boolean
  toggling: boolean
  onRemove: () => void
  /** Starts the OAuth flow (rows reporting needsAuth only). */
  onAuthorize: () => void
  onEdit: () => void
  /** Opens the inspect modal — only fires for read-only (config-sourced)
   *  cards; writable cards route right-click to onEdit instead. */
  onView: () => void
  onToggle: () => void
}

function McpCard({
  server,
  delay,
  authorizing,
  flash,
  removing,
  toggling,
  onRemove,
  onAuthorize,
  onEdit,
  onView,
  onToggle,
}: McpCardProps): React.JSX.Element {
  const t = useT(NS)
  // Status pill tint: green when connected, red on error, neutral
  // otherwise. Disabled wins over the live status — a freshly-disabled
  // server reads OFF (muted card) even if the cached status is still
  // CONNECTED.
  const enabledAndOk = server.enabled && server.status === 'connected'
  const enabledAndErr = server.enabled && server.status === 'error'
  const stateLabel = !server.enabled
    ? 'OFF'
    : server.status === 'connected'
      ? 'CONNECTED'
      : server.status === 'error'
        ? 'ERROR'
        : server.status === 'pending'
          ? 'PENDING'
          : server.status.toUpperCase()
  const cardClass = [
    'hit-card',
    server.source === 'plugin' ? '' : 'is-clickable',
    !server.enabled ? 'is-off' : enabledAndErr ? 'is-error' : '',
    authorizing ? 'is-authorizing' : '',
    toggling ? 'is-toggling' : '',
    flash ? (flash.ok ? 'is-flash-ok' : 'is-flash-err') : '',
    removing ? 'is-removing' : '',
  ]
    .filter(Boolean)
    .join(' ')
  // Config-sourced seeds are read-only — the card body must not
  // toggle (POST /:id/toggle refuses with 403), but the right-click
  // affordance stays: it opens the inspect modal so the user can
  // still see the manifest. Click + keyboard remain inert.
  const readOnly = server.source === 'plugin'
  const statusVariant = enabledAndOk ? 'outline-success' : enabledAndErr ? 'outline-error' : 'outline'
  return (
    <div
      role={readOnly ? undefined : 'button'}
      tabIndex={readOnly ? undefined : 0}
      className={cardClass}
      style={{ '--row-delay': rowDelay(delay) } as React.CSSProperties}
      onClick={readOnly ? undefined : onToggle}
      onContextMenu={
        readOnly
          ? (e) => {
            e.preventDefault()
            onView()
          }
          : (e) => {
            e.preventDefault()
            onEdit()
          }
      }
      onKeyDown={
        readOnly
          ? undefined
          : (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onToggle()
            }
          }
      }
      aria-label={
        readOnly
          ? t('mcp.ariaReadOnly', { name: server.name })
          : t(server.enabled ? 'mcp.ariaDisableEdit' : 'mcp.ariaEnableEdit', { name: server.name })
      }
    >
      <span className="hit-card-icon hit-card-icon--artwork" aria-hidden>
        <ListArtwork kind="mcp" />
      </span>
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{server.name}</span>
          <span className="reg-card-right-hint" aria-hidden>
            <Icon name="mouse-right" />
          </span>
          <span className="hit-card-byline">{server.toolCount} tools</span>
        </div>
        {/* Transport-aware: stdio shows a shell `$ command args` line; http/sse
            carries a `url` with no command, so render the remote endpoint with
            an outbound glyph instead of an empty shell prompt. */}
        <div className="hit-card-desc hit-card-desc--id">
          {server.url ? (
            <>↗ {server.url}</>
          ) : readOnly && !server.command ? (
            <>{t('mcp.pluginManaged')}</>
          ) : (
            <>
              $ {server.command} {server.args.join(' ')}
            </>
          )}
        </div>
        <div className="hit-card-tags">
          <Badge variant={statusVariant} className={m('hit-card-status')}>{stateLabel}</Badge>
          {authorizing ? (
            <Badge variant="outline-business" title={t('mcp.oauthWaitingHint')}>
              <LoadingIndicator size={11} />
              {t('mcp.authorizing')}
            </Badge>
          ) : null}
          {readOnly ? (
            <Badge variant="outline" title={t('mcp.pluginReadOnlyHint')}>
              {t('mcp.pluginRegistered')}
            </Badge>
          ) : null}
          {server.lastError ? (
            <Badge variant="outline-error" title={server.lastError}>
              !
            </Badge>
          ) : null}
        </div>
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source">{server.url ? 'remote' : 'stdio'}</span>
        {/* Authorize (OAuth park) + remove — remove stays locked to
            IPC-managed entries; plugin-registered rows are read-only. */}
        {server.command || server.url || !readOnly ? (
          <span className="hit-card-mini-actions">
            {/* Authorization entry point — the flash pill is a transient
                verdict (absolute, pointer-events:none), so the affordance
                lives here, where the row's parking state is persistent. */}
            {server.needsAuth ? (
              <Button
                variant="ghost"
                iconOnly
                className={m(`mcp-auth-btn${authorizing ? ' is-running' : ''}`)}
                onClick={(e) => {
                  e.stopPropagation()
                  onAuthorize()
                }}
                title={
                  authorizing
                    ? t('mcp.authStopTitle')
                    : t('mcp.authStartTitle')
                }
                aria-label={
                  authorizing
                    ? t('mcp.authStopAria', { name: server.name })
                    : t('mcp.authAria', { name: server.name })
                }
              >
                {authorizing ? (
                  <>
                    <span className={m('mcp-auth-ring')} aria-hidden />
                    <Icon name="close" size={14} />
                  </>
                ) : (
                  <Icon name="globe" size={14} />
                )}
              </Button>
            ) : null}
            {server.source !== 'plugin' ? (
              <Button
                variant="ghost"
                iconOnly
                className="list-del"
                onClick={(e) => {
                  e.stopPropagation()
                  onRemove()
                }}
                title={t('common.delete')}
                aria-label={t('common.deleteNamed', { name: server.name })}
              >
                <Icon name="trash" size={14} />
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {flash ? (
        <div className={m('reg-card-flash')} aria-live="polite">
          <span className={m('reg-card-flash-pill')}>
            <Icon name={flash.ok ? 'check' : 'alert-triangle'} size={16} />
            <span>
              {flash.ok ? t('mcp.authSuccess') : t('mcp.authFailed')}
            </span>
          </span>
        </div>
      ) : null}
    </div>
  )
}
