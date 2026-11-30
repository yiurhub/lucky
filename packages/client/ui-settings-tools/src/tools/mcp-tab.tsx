import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { EmptyState, Button, AdaptiveGridSkeleton, Modal, TextInput } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { connectEvents } from '@lucky/client-runtime/core/api-client.js'
import css from '../tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { McpAddModal, type McpAddPayload } from './mcp-add'
import { HubSearch } from './hub-search'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay, tileInitial } from '@lucky/ui-settings/tools/shared.js'
import {
  addMcpServer,
  authenticateMcpServer,
  listMcpServers,
  refreshMcpServers,
  removeMcpServer,
  testMcpServer,
  toggleMcpServer,
  updateMcpServer,
} from '@lucky/client-runtime/apis/mcp.js'

const m = makeScoped(css)

/** Browser-callback window for the OAuth flow. The panel polls the server
 *  list until the park clears — either it connected, or the flow gave up and
 *  the card stays actionable for a retry. */
const AUTH_POLL_MS = 2500
const AUTH_POLL_ATTEMPTS = 120

// `source` discriminates IPC-managed entries (added/edited via this tab,
// toggleable, removable) from config-sourced seeds (the agent's runtime
// defaults from `config.json`'s `mcpServers`). Config-sourced seeds are
// read-only in the UI: their toggle / test / remove affordances are
// hidden so the user doesn't think a flip in the panel will persist
// (the backend's POST /:id/toggle and DELETE refuse them with 403).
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
  enabled: boolean
  source?: 'ipc' | 'config'
}
interface McpTestFlash {
  ok: boolean
  /** The endpoint answered 401/403 — alive but unauthenticated. Rendered
   *  as 需要认证 instead of the blanket 无法连接. */
  needsAuth?: boolean
  /** Fetch-layer failure — lucky's backend itself was unreachable, which
   *  says nothing about the MCP endpoint. Rendered as 后端不可达. */
  backendDown?: boolean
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

export function McpTab(): React.JSX.Element {
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<McpModalState>({ kind: 'closed' })
  const [refreshing, setRefreshing] = useState(false)
  // Per-id locks, never one shared slot: a single hung row must not disable
  // the same affordance on every other row. `authorizing` outlives the click
  // (the OAuth flow waits on a browser round-trip).
  const [testing, setTesting] = useState<Set<string>>(new Set())
  const [authorizing, setAuthorizing] = useState<Set<string>>(new Set())
  // Rows whose re-enable handshake is running. The probe spawns the server /
  // runs the remote initialize, which takes seconds — this is what the card
  // shows during them, so a click is never a wait with no answer.
  const [connecting, setConnecting] = useState<Set<string>>(new Set())
  const [flash, setFlash] = useState<Record<string, McpTestFlash | undefined>>({})
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  const [toggling, setToggling] = useState<Set<string>>(new Set())
  // Set on unmount so the authorization poll stops touching state.
  const gone = useRef(false)
  useEffect(
    () => () => {
      gone.current = true
    },
    [],
  )
  // Ids whose authorization wait the user waved off. The browser flow keeps
  // running server-side; the panel just stops watching it.
  const authStopped = useRef(new Set<string>())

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
      return mapped
    } catch (e) {
      if (servers === null) setLoadError(e instanceof Error ? errorMessage(e) : String(e))
      return []
    }
  }
  // Poll the server list until the just-installed entry appears. mcp.add
  // connects before returning, but the list refetch can still race the
  // backend's async write - backoff retries close the "list didn't refresh"
  // gap. `key` is the installed server's name.
  async function reloadUntilFound(key?: string): Promise<void> {
    const want = key?.trim().toLowerCase()
    const found = (list: McpServer[]): boolean => !want || list.some(s => s.name.toLowerCase() === want)
    if (found(await fetchFast())) return
    for (const d of [400, 900, 1500, 2200]) {
      await new Promise(resolve => window.setTimeout(resolve, d))
      if (found(await fetchFast())) return
    }
  }
  const fetchFresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      const list = await refreshMcpServers()
      setServers(Array.isArray(list) ? list : [])
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? errorMessage(e) : String(e))
    } finally {
      setRefreshing(false)
    }
  }
  useEffect(() => {
    void fetchFast()
    void fetchFresh()
  }, [])
  // Remote toggle (another window) → refetch so the status pill + the
  // Tools tab reconcile. The backend relays toggles over the events WS as
  // `mcp.enabled-changed`; the panel only mounts while its page is active,
  // so the socket lives exactly as long as the list does.
  useEffect(
    () =>
      connectEvents(
        (event) => {
          if (event === 'mcp.enabled-changed') void fetchFast()
        },
        () => {},
      ),
    [],
  )
  async function toggle(id: string, enabled: boolean): Promise<void> {
    if (toggling.has(id)) return
    setToggling(prev => new Set(prev).add(id))
    try {
      // Re-enable: probe first via the test endpoint. If the probe fails
      // (无法连接) or throws, abort the re-enable — the optimistic
      // enabled flip hasn't happened yet, so no revert is needed. The
      // probe result lands in the shared `flash` state so the user sees
      // the same 可连接 / 无法连接 overlay they'd see from the test
      // button. A 401/403 counts as reachable: the server answers, it
      // just needs authorization — enabling it is what parks it so the
      // 授权 affordance appears.
      if (enabled) {
        // The sweep is the wait's own feedback — without it the card sits
        // still through the handshake and the click reads as dead.
        setConnecting(prev => new Set(prev).add(id))
        let probeOk = false
        try {
          const r = await testMcpServer(id)
          probeOk = r.ok || !!r.needsAuth
          flashFor(id, { ok: probeOk, needsAuth: !!r.needsAuth, backendDown: !!r.backendDown })
        } catch {
          flashFor(id, { ok: false, backendDown: true })
        }
        if (!probeOk) return
      }
      // Optimistic flip + toggle, then re-read the list so the new live
      // status (connected / error) lands. Without this fetchFast the
      // optimistic enabled flip reads as IDLE-status-while-ON (cached
      // status only refreshes on the next refetch).
      setServers(prev => (prev ?? []).map(s => (s.id === id ? { ...s, enabled } : s)))
      const r = await toggleMcpServer(id, enabled)
      if (!r.ok) throw new Error(r.error ?? '后端不可达')
      void fetchFast()
    } catch (e) {
      // Toggle threw after the optimistic flip — revert.
      setServers(prev => (prev ?? []).map(s => (s.id === id ? { ...s, enabled: !enabled } : s)))
      setLoadError(e instanceof Error ? errorMessage(e) : String(e))
    } finally {
      setConnecting((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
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
    if (!r.ok && r.status === 0) return { ok: false, error: '后端不可达 — 检查 lucky 是否在运行' }
    return unwrap(r, 'manifest 已保存，但连接到 server 失败')
  }
  async function amend(id: string, payload: McpAddPayload): Promise<{ ok: boolean; error?: string }> {
    // Same single-handshake contract as `add`; a failed remote amend
    // restores the previous manifest server-side and arrives as an HTTP
    // error. A stdio spec that can't connect saves with status='error'
    // and we forward that to the modal so the user can edit again.
    const r = await updateMcpServer(id, toBody(payload))
    void fetchFast()
    if (!r.ok && r.status === 0) return { ok: false, error: '后端不可达 — 检查 lucky 是否在运行' }
    return unwrap(r, 'manifest 已更新，但重新连接失败')
  }
  function remove(id: string): void {
    if (removing.has(id)) return
    setRemoving(prev => new Set(prev).add(id))
    window.setTimeout(() => {
      void removeMcpServer(id)
        .then(() => fetchFresh())
        .finally(() => {
          setRemoving((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        })
    }, 280)
  }
  async function test(id: string): Promise<void> {
    if (testing.has(id)) return
    setTesting(prev => new Set(prev).add(id))
    try {
      const r = await testMcpServer(id)
      flashFor(id, { ok: r.ok, needsAuth: !!r.needsAuth, backendDown: !!r.backendDown })
      await fetchFast()
    } catch {
      flashFor(id, { ok: false, backendDown: true })
    } finally {
      setTesting((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }
  /** Start the backend's OAuth flow for a parked server, then watch the list
   *  until the park clears. The backend's own flow has a five-minute
   *  browser-callback budget, so this is a background wait rather than a
   *  lock: only this row's button changes, and a second click on it stops the
   *  watch (the flow itself keeps running server-side). */
  async function authorize(id: string): Promise<void> {
    // Second click = stop waiting. The row goes back to whatever the next
    // list paint reports, so a flow finished in the browser in the meantime
    // still shows up as connected.
    if (authorizing.has(id)) {
      authStopped.current.add(id)
      return
    }
    authStopped.current.delete(id)
    setAuthorizing(prev => new Set(prev).add(id))
    try {
      const r = await authenticateMcpServer(id)
      if (!r.ok && r.status === 0) {
        setLoadError('后端不可达 — 检查 lucky 是否在运行')
        return
      }
      if (!r.ok) {
        setLoadError(r.error ?? '授权未能启动')
        return
      }
      for (let i = 0; i < AUTH_POLL_ATTEMPTS && !gone.current; i++) {
        await new Promise(resolve => window.setTimeout(resolve, AUTH_POLL_MS))
        if (authStopped.current.has(id)) return
        const list = await fetchFast()
        if (!list.some(s => s.id === id && s.needsAuth)) {
          // Park cleared — the row is authorized. The flash carries the
          // payoff instead of leaving a silent card swap.
          flashFor(id, { ok: true })
          return
        }
      }
    } finally {
      authStopped.current.delete(id)
      setAuthorizing((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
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
    <section className="panel-page panel-page--list">
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>MCP Servers</h3>
          <span className="panel-page-sub">
            {refreshing ? '正在重新探测每个 server…' : '搜索官方 MCP Registry · 一键安装 · 或手动添加'}
          </span>
        </div>
        <div className="panel-page-actions">
          <TextInput
            className={m('skills-filter')}
            clearable
            value={filter}
            onChange={setFilter}
            placeholder="筛选 server…"
          />
          <Button
            variant="ghost"
            iconOnly
            aria-label={refreshing ? '刷新中' : '刷新'}
            title={refreshing ? '刷新中…' : '刷新'}
            onClick={() => void fetchFresh()}
            disabled={refreshing}
          >
            <Icon name="refresh" size={12} />
          </Button>
          <Button variant="secondary" onClick={() => { setMode({ kind: 'add' }) }}>
            <Icon name="plus" size={12} /> 手动添加
          </Button>
          <Button variant="primary" onClick={() => { setInstallOpen(true) }}>
            <Icon name="plus" size={12} /> 安装
          </Button>
        </div>
      </header>

      <div className="skills-installed">
        <div className="skills-zone-head">
          <span className="skills-zone-eyebrow">SERVERS</span>
          <span className="skills-zone-meta">{servers === null ? '加载中…' : `${visibleServers.length}/${servers.length} 个`}</span>
        </div>

        {loadError ? (
          <EmptyState
            variant="error"
            title="加载失败"
            hint={loadError}
            action={{ label: '重试', onClick: () => void fetchFresh() }}
          />
        ) : firstLoad ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={2}
            onSkip={() => { setServers([]) }}
            skipHint="点击跳过加载"
          />
        ) : servers.length === 0 ? (
          <EmptyState
            variant="empty"
            title="还没有 MCP server"
            hint="在上方搜索官方 Registry 一键安装，或点「手动添加」填 manifest"
          />
        ) : visibleServers.length === 0 ? (
          <EmptyState variant="empty" title="没有匹配的 server" hint="清空筛选或换一个关键词" />
        ) : (
          <div className="hit-list">
            {visibleServers.map((s, i) => (
              <McpCard
                key={s.id}
                server={s}
                delay={i}
                testing={testing.has(s.id)}
                authorizing={authorizing.has(s.id)}
                connecting={connecting.has(s.id)}
                flash={flash[s.id] ?? null}
                removing={removing.has(s.id)}
                toggling={toggling.has(s.id)}
                onRemove={() => { remove(s.id) }}
                onTest={() => void test(s.id)}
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
        title="安装 MCP Server"
        size="lg"
        shellClassName={m('install-modal')}
        hideConfirm
        onClose={() => { setInstallOpen(false) }}
        onConfirm={() => { setInstallOpen(false) }}
      >
        <HubSearch
          kind="mcp"
          installedKeys={installedKeys}
          onInstalled={(key) => {
            void reloadUntilFound(key)
            setInstallOpen(false)
          }}
          onCustom={() => {
            setInstallOpen(false)
            setMode({ kind: 'add' })
          }}
          placeholder="搜索 MCP Registry — github, filesystem, slack, sqlite…"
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
  testing: boolean
  /** The OAuth flow for this row is running — its start round-trip plus the
   *  browser callback. */
  authorizing: boolean
  /** This row's re-enable handshake is in flight — it is still off, but the
   *  card must not read as idle through it. */
  connecting: boolean
  flash: McpTestFlash | null
  removing: boolean
  toggling: boolean
  onRemove: () => void
  onTest: () => void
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
  testing,
  authorizing,
  connecting,
  flash,
  removing,
  toggling,
  onRemove,
  onTest,
  onAuthorize,
  onEdit,
  onView,
  onToggle,
}: McpCardProps): React.JSX.Element {
  // Status pill tint: green when connected, red on error, neutral
  // otherwise. Disabled wins over the live status — a freshly-disabled
  // server reads OFF (muted card) even if the cached status is still
  // CONNECTED. A connecting row is not muted: it is the one the user is
  // waiting on, so the sweep has to be able to carry the wait.
  const enabledAndOk = server.enabled && server.status === 'connected'
  const enabledAndErr = server.enabled && server.status === 'error'
  const stateLabel = connecting
    ? '连接中'
    : !server.enabled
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
    server.source === 'config' ? '' : 'is-clickable',
    !server.enabled && !connecting ? 'is-off' : enabledAndErr ? 'is-error' : '',
    testing ? 'is-testing' : '',
    connecting ? 'is-connecting' : '',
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
  const readOnly = server.source === 'config'
  const statusTagClass = connecting
    ? ' hit-tag--accent'
    : enabledAndOk
      ? ' hit-tag--ok'
      : enabledAndErr
        ? ' hit-tag--danger'
        : ''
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
          ? `${server.name}（来源 config.json，只读 · 右键查看）`
          : `${server.enabled ? '关闭' : '开启'} ${server.name}（右键编辑 manifest）`
      }
    >
      <span className="hit-card-icon" aria-hidden>
        {tileInitial(server.name)}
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
          ) : (
            <>
              $ {server.command} {server.args.join(' ')}
            </>
          )}
        </div>
        <div className="hit-card-tags">
          <span className={m(`hit-tag hit-card-status${statusTagClass}`)}>{stateLabel}</span>
          {authorizing ? (
            <span className={m('hit-tag hit-tag--accent')} title="已打开浏览器，等待 OAuth 回调">
              等待授权…
            </span>
          ) : null}
          {readOnly ? (
            <span className="hit-tag" title="来源：config.json（只读）">
              config.json
            </span>
          ) : null}
          {server.lastError ? (
            <span className={m('hit-tag hit-tag--danger')} title={server.lastError}>
              !
            </span>
          ) : null}
        </div>
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source">{server.url ? 'remote' : 'stdio'}</span>
        {/* Test button — backend /test accepts BOTH sources and BOTH
            transports (stdio spawn / remote initialize probe), so every
            card keeps the affordance. Remove + toggle stay locked to
            IPC-managed entries. */}
        {server.command || server.url || !readOnly ? (
          <span className="hit-card-mini-actions">
            {/* Authorization entry point — the flash pill is a transient
                verdict (absolute, pointer-events:none), so the affordance
                lives here, where the row's parking state is persistent. */}
            {server.needsAuth ? (
              <button
                type="button"
                className={m(`reg-card-mini-btn mcp-auth-btn${authorizing ? ' is-running' : ''}`)}
                onClick={(e) => {
                  e.stopPropagation()
                  onAuthorize()
                }}
                title={
                  authorizing
                    ? '已在浏览器打开授权页 · 点此停止等待（授权本身不受影响）'
                    : '在浏览器中完成 OAuth 授权'
                }
                aria-label={authorizing ? `停止等待 ${server.name} 授权` : `授权 ${server.name}`}
              >
                {authorizing ? (
                  <>
                    <span className={m('mcp-auth-ring')} aria-hidden />
                    <Icon name="close" size={10} />
                  </>
                ) : (
                  <Icon name="globe" size={11} />
                )}
              </button>
            ) : null}
            {server.command || server.url ? (
              <button
                type="button"
                className={`reg-card-mini-btn${testing ? ' is-testing' : ''}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onTest()
                }}
                disabled={testing}
                title="测试连通性"
                aria-label={`测试 ${server.name} 连通性`}
              >
                <span className={testing ? m('reg-card-spinner') : ''} aria-hidden>
                  {testing ? null : <Icon name="send" size={11} />}
                </span>
              </button>
            ) : null}
            {server.source !== 'config' ? (
              <button
                type="button"
                className="reg-card-mini-btn is-danger"
                onClick={(e) => {
                  e.stopPropagation()
                  onRemove()
                }}
                title="删除"
              >
                <Icon name="trash" size={11} />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {flash ? (
        <div className={m('reg-card-flash')} aria-live="polite">
          <span className={m('reg-card-flash-pill')}>
            <Icon name={flash.ok ? 'check' : 'alert-triangle'} size={16} />
            <span>
              {flash.ok ? '可连接' : flash.needsAuth ? '需要认证' : flash.backendDown ? '后端不可达' : '无法连接'}
            </span>
          </span>
        </div>
      ) : null}
    </div>
  )
}
