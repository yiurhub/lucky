import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { prefersReducedMotion } from '@lucky/client-runtime/utils/animations/index.js'
// Sessions — top-level nav tab. Lists every session from
// `sessions:list`, opens the dsh agents window on row click.
// Sub-components live in `./sessions/`; this file is the orchestrator.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { AsyncContent, Button, RefreshButton, Dropdown, Modal, Skeleton, TextInput, useAdaptiveCount } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { openSessionInDsh } from '@lucky/client-runtime/apis/sessions.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { connectEvents, getCwdConfig, getModelCatalog, setSessionModel } from '@lucky/client-runtime/core/api-client.js'
import type { Persona } from '@lucky/contracts/types.js'
import { SessionCard } from './sessions/session-card'
import type { Session } from './sessions/shared'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import css from './sessions-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { NS } from './locales.js'
import {
  bindSession,
  bindSessionPersona as bindSessionPersonaApi,
  createSession as createSessionApi,
  deleteSession,
  getSessionStats,
  listSessions,
} from '@lucky/client-runtime/apis/sessions.js'

const m = makeScoped(css)

// Row pitch of a real session card (its box + the grid gap), for the
// adaptive count that keeps the loading list the height of the visible
// panel. Calibrated to the card the bones stand in for, not to the bones,
// or the list overshoots the placeholder the moment it lands. The card
// stacks to one column below 720px, so the pitch follows its breakpoint —
// counting at the wide pitch there overshoots by more than twice.
const SESSION_ROW_PX = 106
const SESSION_ROW_PX_NARROW = 291
const NARROW_CARD_QUERY = '(max-width: 720px)'

/** Floor on the spacing between two list reads. The socket below fires once
 *  per dsh projection change — many per second while a turn runs — and a read
 *  per event puts a burst of overlapping requests on the list route. */
const REFRESH_MIN_MS = 1200

/** Whether the card's single-column breakpoint is in force. Read after mount
 *  and on every breakpoint change — the console is resizable, and the pitch
 *  the count divides by has to move with it. */
function useNarrowCard(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_CARD_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(NARROW_CARD_QUERY)
    const sync = (): void => { setNarrow(mq.matches) }
    sync()
    mq.addEventListener('change', sync)
    return () => { mq.removeEventListener('change', sync) }
  }, [])
  return narrow
}

export function SessionsPanel(): React.JSX.Element {
  const t = useT(NS)
  const { ui, personas: personasStore, health } = useStores()
  const [healthState] = health
  const [uiState] = ui
  const [personasState] = personasStore
  // Backend's `s.active` is always false here (live2d never calls
  // /bind), so derive the active row from the renderer's settings
  // store instead.
  const activeSessionId = uiState.settings?.sessionId ?? null
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [newId, setNewId] = useState('')
  const [newPersona, setNewPersona] = useState('')
  // Personas dropdown reads the shared store so saves from the persona
  // panel show up immediately on the next modal open — the store
  // already subscribes to `personas:list-changed`.
  const personas = Array.isArray(personasState.list) ? personasState.list : []
  const [loadError, setLoadError] = useState<string | null>(null)
  // Pending delete — when set, the confirmation modal is open. The
  // actual delete fires only when the user clicks the danger confirm button.
  const [pendingDelete, setPendingDelete] = useState<Session | null>(null)
  // Per-session in-flight flags so deleting A never blocks or marks B.
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set())
  const deletingIdsRef = useRef<Set<string>>(new Set())
  function setDeleting(id: string, on: boolean): void {
    const next = new Set(deletingIdsRef.current)
    if (on) next.add(id)
    else next.delete(id)
    deletingIdsRef.current = next
    setDeletingIds(next)
  }
  // List reads are a serialized chain — one in flight, at most one queued
  // behind it — and carry the write generation they were issued under: a read
  // that started before a write describes the list as it was then, so its late
  // response is dropped rather than replacing the fresh one. That late
  // response is what used to put a deleted session back on screen.
  const chain = useRef<Promise<void>>(Promise.resolve())
  const queued = useRef<{ gen: number; done: Promise<void> } | null>(null)
  const writeGen = useRef(0)
  const readAt = useRef(0)
  // Refs for auto-scrolling the active card into view on first paint.
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})
  // Light rows paint immediately; stats fill per row on a small pool, active
  // first. Titles/models come from the boot-prewarmed meta cache / light row.
  const hydratedAt = useRef<Map<string, number>>(new Map())
  const sessionsRef = useRef<Session[] | null>(null)
  function updateSessions(fn: (prev: Session[] | null) => Session[] | null): void {
    const next = fn(sessionsRef.current)
    if (next === sessionsRef.current) return
    sessionsRef.current = next
    setSessions(next)
  }
  function hydrateStats(rows: Session[]): void {
    const queue = rows
      .filter(row => row.stats === null && hydratedAt.current.get(row.id) !== row.updatedAt)
      .sort((a, b) => Number(b.active) - Number(a.active))
    if (queue.length === 0) return
    for (const row of queue) hydratedAt.current.set(row.id, row.updatedAt)
    const work = async (): Promise<void> => {
      for (;;) {
        const row = queue.shift()
        if (row === undefined) return
        try {
          const stats = await getSessionStats(row.id)
          updateSessions(prev => prev === null ? prev : prev.map(item => item.id === row.id && item.updatedAt === row.updatedAt
            ? { ...item, stats, contextPressure: stats.contextPressure ?? item.contextPressure }
            : item))
        } catch {
          if (hydratedAt.current.get(row.id) === row.updatedAt) hydratedAt.current.delete(row.id)
        }
      }
    }
    for (let i = 0; i < Math.min(3, queue.length); i += 1) void work()
  }
  // Default the bound persona to the first available whenever the list
  // loads — but only if the user hasn't picked anything yet, so we don't
  // overwrite an in-progress selection when the list re-fetches.
  useEffect(() => {
    if (personas.length > 0 && !newPersona) setNewPersona(personas[0].id)
  }, [personas, newPersona])

  function refresh(afterWrite = false): Promise<void> {
    if (afterWrite) writeGen.current++
    const gen = writeGen.current
    // Join a read that has not been issued yet; a caller arriving during one
    // queues behind it, so no two reads are ever in flight together.
    const waiting = queued.current
    if (waiting && waiting.gen === gen) return waiting.done
    const done = chain.current.then(async () => {
      queued.current = null
      const wait = Math.max(0, readAt.current + REFRESH_MIN_MS - Date.now())
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
      readAt.current = Date.now()
      // A write landed while this read waited — its own read supersedes it.
      if (gen !== writeGen.current) return
      try {
        setLoadError(null)
        const list = await listSessions({ stats: false })
        if (gen !== writeGen.current) return
        const next = Array.isArray(list) ? list.filter((s): s is Session => typeof s.id === 'string') : []
        // The light list ships every row with stats:null; replacing the array
        // wholesale would wipe the stats/context pressure already hydrated
        // for rows whose log version has not moved, leaving their rings and
        // counts blank until the next event. Carry those fields over.
        const prevById = new Map((sessionsRef.current ?? []).map(item => [item.id, item]))
        const merged = next.map((row) => {
          const old = prevById.get(row.id)
          return old !== undefined && old.updatedAt === row.updatedAt && (old.stats !== null || old.contextPressure !== null)
            ? { ...row, stats: old.stats, contextPressure: old.contextPressure }
            : row
        })
        // A projection event can fire without changing any visible row; keep
        // the previous array so the grid does not re-render for nothing.
        updateSessions(prev => JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged)
        hydrateStats(merged)
      } catch (e) {
        if (gen !== writeGen.current) return
        setLoadError(e instanceof Error ? errorMessage(e) : String(e))
        hydratedAt.current.clear()
        updateSessions(() => [])
      }
    })
    chain.current = done
    queued.current = { gen, done }
    return done
  }
  // Gated on the readiness dot like every other backend-owned read in this
  // window: a panel that mounts before `lucky serve` answers asks it nothing.
  // `probing` is a transient pre-resolved state on each poll cycle, so the
  // effect re-runs on a settled verdict only.
  //
  // `hostReady` is the second gate, and it is the one that matters here: the
  // listener binds before the boot phases run, so `live` alone can still be a
  // backend whose dsh host is booting — a list read then comes back empty and
  // a bind 404s. Waiting for the host's own verdict is what keeps the first
  // read from being the empty one that never gets retried.
  useEffect(() => {
    if (healthState.state !== 'live' || !healthState.hostReady) return
    void refresh()
    // refresh() is re-created per render; the two verdicts are the trigger.
  }, [healthState.state, healthState.hostReady])
  useRefreshOnActivate(() => { void refresh() })
  function refreshNow(): void {
    setRefreshing(true)
    void refresh().finally(() => { setRefreshing(false) })
  }

  // The catalog route answers `catalog:null` while the dsh host boots. The
  // panel is warmed at startup, so the mount-time read can lose that race and
  // leave every model picker empty for the window's lifetime — re-read once
  // the host reports ready.
  useEffect(() => {
    if (healthState.state === 'live' && healthState.hostReady) void loadCatalog()
    // loadCatalog is re-created per render; the host verdict is the trigger.
  }, [healthState.state, healthState.hostReady])

  // Model choices for the per-session pickers: dsh's own catalog, the list its
  // picker renders. Only routes dsh reports — a session's selection is a
  // concrete route (dsh's picker has no "clear" either), and lucky's global
  // default is a separate setting. Re-read when a provider config or the host
  // moves; a failed read keeps the last known list rather than emptying it.
  const [modelItems, setModelItems] = useState<{ value: string; label: string; sub?: string }[]>([])
  // Two facts the create dialog states but does not own: where a new session is
  // born (the configured default working directory) and the model it starts on
  // (dsh's global default). Both are read from the same places the backend
  // reads, so the dialog cannot promise a directory or a model the create would
  // not use.
  const [cwdConfig, setCwdConfig] = useState('')
  const [defaultModel, setDefaultModel] = useState('')
  // Catalog reads retry with backoff while the host reports no catalog (null)
  // or only failures — so a boot-time null does not leave every model picker
  // empty until a config event happens to arrive.
  const catalogSeq = useRef(0)
  const catalogRetry = useRef<number | null>(null)
  const catalogAttempts = useRef(0)
  function retryCatalog(): void {
    if (catalogRetry.current !== null) window.clearTimeout(catalogRetry.current)
    catalogRetry.current = null
    if (catalogAttempts.current >= 12) return
    const delay = Math.min(1000 * 2 ** catalogAttempts.current, 10_000)
    catalogAttempts.current += 1
    catalogRetry.current = window.setTimeout(() => {
      catalogRetry.current = null
      void loadCatalog()
    }, delay)
  }
  async function loadCatalog(): Promise<void> {
    const seq = ++catalogSeq.current
    if (catalogRetry.current !== null) {
      window.clearTimeout(catalogRetry.current)
      catalogRetry.current = null
    }
    const [catalog, cwd] = await Promise.all([getModelCatalog(), getCwdConfig().catch(() => null)])
    if (seq !== catalogSeq.current) return
    if (cwd) setCwdConfig(cwd.cwd)
    if (catalog === null) {
      retryCatalog()
      return
    }
    const selection = catalog.default
    if (selection.provider && selection.model) setDefaultModel(`${selection.provider}/${selection.model}`)
    // Keep the last known rows when every lookup failed; an empty catalog with
    // no failures is a real "no models" answer and clears them.
    if (catalog.groups.length > 0 || catalog.failures.length === 0) {
      setModelItems(
        catalog.groups.flatMap(g => g.models.map(mm => ({ value: `${g.id}/${mm.id}`, label: mm.name, sub: g.name }))),
      )
    }
    // A failed provider group retries — a recovered provider must not stay
    // missing until the next config event.
    if (catalog.failures.length > 0) {
      retryCatalog()
      return
    }
    catalogAttempts.current = 0
  }
  useEffect(() => {
    void loadCatalog()
    return () => {
      if (catalogRetry.current !== null) window.clearTimeout(catalogRetry.current)
    }
  }, [])
  // This list is live, not a snapshot: every session-affecting change re-reads
  // it. `session.meta-changed` is lucky's relay of dsh's own signals — its
  // projection registry (model/effort, blank bit, prompt time, context
  // pressure, i.e. everything a turn touches) plus its title and permission
  // facts — and it fires for sessions this panel is not bound to as well, so
  // the socket carries no session filter (`sessionFilter: false`, the same
  // choice the agents panel makes). `gateway.ready` is the socket's accept
  // handshake: the resync for whatever it missed while down, a backend restart
  // included. Nothing here polls.
  useEffect(
    () =>
      connectEvents(
        (event) => {
          if (event === 'gateway.ready') {
            void refresh()
            void loadCatalog()
            return
          }
          if (event === 'session.added' || event === 'session.removed' || event === 'session.meta-changed') {
            void refresh()
          }
          if (event === 'config.changed') void loadCatalog()
        },
        () => {},
        undefined,
        { sessionFilter: false },
      ),
    [],
  )

  // The panel stays mounted while the console window is hidden (windows are
  // hidden, never destroyed) — re-read on every re-show so nothing that landed
  // unseen stays on screen.
  useEffect(() => {
    const onVisible = (): void => {
      if (!document.hidden) {
        void refresh()
        void loadCatalog()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => { document.removeEventListener('visibilitychange', onVisible) }
  }, [])

  // After the active session first appears in the loaded list, scroll
  // its card into view. Re-fires when the active id changes or when
  // the active id enters the list — never on a single-row stats
  // refresh of the same list.
  const activeInList = sessions?.some(s => s.id === activeSessionId) ?? false
  useEffect(() => {
    if (!activeSessionId || !activeInList) return
    requestAnimationFrame(() => {
      const el = cardRefs.current[activeSessionId]
      el?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' })
    })
  }, [activeSessionId, activeInList])

  async function createSession(): Promise<void> {
    const id = newId.trim()
    if (!id) return
    // The dialog stays open on a refusal — the backend's message names what to
    // change (a spent id), and closing on it would read as "nothing happened".
    const r = await createSessionApi({ id, persona: newPersona }).catch((e: unknown) => ({
      ok: false as const,
      status: 0,
      error: e instanceof Error ? errorMessage(e) : String(e),
    }))
    if (!r.ok) {
      bus.emit('ui:toast', { text: r.error ?? t('toast.createFailed', { status: r.status }), durationMs: 6000 })
      return
    }
    setShowNew(false)
    setNewId('')
    // Creating is not switching: the new row is in the list on its own (the
    // list shows what exists), and which session the windows follow is the
    // user's bind. The create carries the chosen persona, and that binding is
    // also what marks the row as lucky's own — a session with no turns yet is
    // listed by its binding as well as by being the seat
    // (`routes/session/sessions.ts`).
    await refresh(true)
  }

  async function bind(id: string): Promise<void> {
    // One write: the backend's active-session flag is the only place this
    // lives, and every window resolves it from there. The dsh window's own
    // navigation is its own — this never moves it.
    try {
      const r = await bindSession(id)
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      await refresh(true)
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.bindFailed', { error: errorMessage(e) }), durationMs: 5000 })
    }
  }

  /** Rebind one session's persona without touching the active session —
   *  the session's own card row in config.json's personas map is the only
   *  thing that moves. */
  async function bindSessionPersona(id: string, personaId: string): Promise<void> {
    try {
      const r = await bindSessionPersonaApi(id, personaId)
      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
      await refresh(true)
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.bindPersonaFailed', { error: errorMessage(e) }), durationMs: 5000 })
    }
  }

  /** Rebind one session's model — dsh's own selection, so dsh's picker and
   *  the session's next request follow. */
  async function bindSessionModel(id: string, modelId: string): Promise<void> {
    try {
      const ok = await setSessionModel(id, modelId)
      if (!ok) throw new Error(t('error.modelRejected'))
      await refresh(true)
    } catch (e) {
      bus.emit('ui:toast', { text: t('toast.bindModelFailed', { error: errorMessage(e) }), durationMs: 5000 })
    }
  }

  function remove(id: string): void {
    // Look up the full Session so the confirmation modal can show
    // id + persona + model in a recognisable preview (and warn when
    // the user is about to delete the currently-active session).
    const target = sessions?.find(s => s.id === id) ?? null
    setPendingDelete(target)
  }

  /** Run one session's delete independently of every other row: the modal
   *  closes on confirm, the request owns only `id`, and success/error both
   *  announce on the toast bus. */
  function confirmDelete(): void {
    if (!pendingDelete) return
    const { id } = pendingDelete
    setPendingDelete(null)
    void deleteSessionById(id)
  }

  async function deleteSessionById(id: string): Promise<void> {
    if (deletingIdsRef.current.has(id)) return
    setDeleting(id, true)
    let status = 0
    let error: string | undefined
    let ok = false
    try {
      const r = await deleteSession(id).catch((e: unknown) => ({
        ok: false as const,
        status: 0,
        error: e instanceof Error ? errorMessage(e) : String(e),
      }))
      ok = r.ok
      if (!r.ok) {
        status = r.status
        error = r.error
      }
    } finally {
      setDeleting(id, false)
    }
    if (!ok) {
      bus.emit('ui:toast', { text: error ?? t('toast.deleteFailed', { status }), durationMs: 6000 })
      return
    }
    // Gone on the backend — drop the row now rather than waiting on the
    // re-read, which the write generation keeps from reviving it.
    updateSessions(prev => prev?.filter(s => s.id !== id) ?? prev)
    bus.emit('ui:toast', { text: t('toast.deleted', { id }), durationMs: 4000 })
    await refresh(true)
  }

  // Active session leads the list, then by updatedAt desc — the most
  // recently used session stays at the top even when it isn't the
  // active one. `active` is recomputed from `activeSessionId` because
  // the backend's `s.active` is always false in this code path.
  const ordered = useMemo(() => {
    if (!sessions) return null
    // Every session dsh holds, exactly as dsh lists it — dsh's own list
    // reports a turn-less session as `blank` rather than dropping it (its
    // sidebar renders it as that workspace's "new conversation" slot). A
    // filter here hid a session the moment it was created, which is what the
    // create flow used to answer by switching to it.
    const enriched = sessions.map(s => ({
      ...s,
      active: s.id === activeSessionId,
    }))
    return [...enriched].sort((a, b) => {
      if (a.active && !b.active) return -1
      if (b.active && !a.active) return 1
      return b.updatedAt - a.updatedAt
    })
  }, [sessions, activeSessionId])

  return (
    <>
      {/* No wrapping Card — flat page: header row + list on canvas. */}
      <section className="panel-page">
        <header className="panel-page-head">
          <div className="panel-page-title">
            <h3>{t('panel.title')}</h3>
            <span className="panel-page-sub">
              {ordered ? t('panel.subtitle', { count: ordered.length }) : undefined}
            </span>
          </div>
          <div className="panel-page-actions">
            <RefreshButton
              label={t('actions.refresh')}
              busyLabel={t('actions.refreshing')}
              busy={refreshing}
              onClick={refreshNow}
            />
            <Button variant="primary" onClick={() => { setShowNew(true) }}>
              {t('panel.new')}
            </Button>
          </div>
        </header>
        <AsyncContent
          data={ordered}
          error={loadError}
          isEmpty={l => l.length === 0}
          emptyTitle={t('panel.emptyTitle')}
          emptyHint={t('panel.emptyHint')}
          loading={<SessionsLoading />}
          onRetry={() => void refresh()}
        >
          {list => (
            <div className={m('sessions-grid')}>
              {list.map(s => (
                <div
                  key={s.id}
                  ref={(el) => {
                    cardRefs.current[s.id] = el
                  }}
                >
                  <SessionCard
                    session={s}
                    stats={s.stats ?? null}
                    personas={personas.map(p => ({ id: p.id, name: p.name }))}
                    modelItems={modelItems}
                    onOpen={() => {
                      // One call carries both halves: the shell opens the
                      // agents window and runs the open inside the dsh page;
                      // a browser opens the dsh UI tab instead.
                      openSessionInDsh(s.id)
                    }}
                    onBind={() => void bind(s.id)}
                    onBindPersona={personaId => void bindSessionPersona(s.id, personaId)}
                    onBindModel={modelId => void bindSessionModel(s.id, modelId)}
                    onRemove={() => { remove(s.id) }}
                    deleting={deletingIds.has(s.id)}
                    defaultModel={defaultModel}
                  />
                </div>
              ))}
            </div>
          )}
        </AsyncContent>
      </section>

      <Modal
        open={showNew}
        title={
          <span className="shell-header">
            <span className="shell-header-eyebrow">NEW</span>
            <span className="shell-header-id">{t('new.title')}</span>
          </span>
        }
        confirmLabel={t('new.confirm')}
        confirmVariant="primary"
        // Fixed box: the ledger below the fields swaps values as the user
        // types, and a dialog that resizes under the cursor moves the button
        // they are aiming at. The size itself is content-shaped — wide enough
        // for the two fields and the four-row ledger, tall enough for the
        // rhythm they make together.
        shellClassName={m('new-session-modal')}
        onConfirm={() => void createSession()}
        onOpenChange={() => { setShowNew(false) }}
      >
        <NewSessionForm
          newId={newId}
          setNewId={setNewId}
          newPersona={newPersona}
          setNewPersona={setNewPersona}
          personas={personas}
          cwd={cwdConfig}
          defaultModel={defaultModel}
        />
      </Modal>

      <Modal
        open={pendingDelete !== null}
        title={
          <span className="shell-header">
            <span className="shell-header-eyebrow">DELETE</span>
            <span className="shell-header-id">{t('delete.title')}</span>
          </span>
        }
        confirmLabel={t('delete.confirm')}
        confirmVariant="danger"
        // The confirmation is the tallest dialog in the console (subject card,
        // active-session banner, consequences). `.ui-modal` sizes itself to its
        // content and the backdrop clips what does not fit, so on a short
        // window the footer — the actual delete button — fell outside the mask.
        // The shell bounds the height and the body scrolls.
        shellClassName={m('delete-session-modal')}
        onConfirm={confirmDelete}
        onOpenChange={() => { setPendingDelete(null) }}
      >
        {pendingDelete ? <DeleteSessionBody session={pendingDelete} /> : null}
      </Modal>
    </>
  )
}

/** "新建会话" modal body — the lead line, the two fields, then a ledger of
 *  what the create will actually produce. The title lives in the Modal's own
 *  head strip (the same shell-header the delete modal wears), so the body
 *  opens on the fields. The ledger is the dialog's reason to be this tall:
 *  every row is a fact the backend decides when the create lands (the id, the
 *  persona binding, the working directory the session is born in, the model it
 *  starts on), and the three the user did not type are read from the same
 *  config the backend obeys. */
function NewSessionForm({
  newId,
  setNewId,
  newPersona,
  setNewPersona,
  personas,
  cwd,
  defaultModel,
}: {
  newId: string
  setNewId: (v: string) => void
  newPersona: string
  setNewPersona: (v: string) => void
  personas: Persona[]
  cwd: string
  defaultModel: string
}): React.JSX.Element {
  const t = useT(NS)
  const trimmed = newId.trim()
  const selectedPersona = personas.find(p => p.id === newPersona)
  const facts: Array<{ key: string; value: string; mono?: boolean }> = [
    { key: t('new.fact.session'), value: trimmed || t('new.pendingId'), mono: true },
    { key: 'Persona', value: selectedPersona ? `${selectedPersona.name} · ${selectedPersona.id}` : t('new.unbound') },
    { key: t('new.fact.cwd'), value: cwd || t('new.backendCwd'), mono: true },
    { key: t('new.fact.model'), value: defaultModel || t('new.globalDefault'), mono: true },
  ]

  return (
    <div className={m('new-session-form')}>
      <p className={m('new-session-desc')}>{t('new.desc')}</p>

      <div className={m('new-session-fields')}>
        <label className={m('new-session-field')} htmlFor="new-session-id">
          <span className={m('new-session-field-label')}>ID</span>
          <TextInput
            id="new-session-id"
            value={newId}
            placeholder={t('new.idPlaceholder')}
            onValueChange={setNewId}
          />
        </label>

        <label className={m('new-session-field')} htmlFor="new-session-persona">
          <span className={m('new-session-field-label')}>Persona</span>
          <Dropdown
            block
            variant="field"
            value={newPersona}
            onValueChange={setNewPersona}
            disabled={personas.length === 0}
            placeholder={personas.length === 0 ? t('new.noPersona') : t('new.unboundPersona')}
            items={personas.map(p => ({ value: p.id, label: p.name, sub: p.id }))}
          />
        </label>
      </div>

      <dl className={m('new-session-facts')}>
        {facts.map(f => (
          <div key={f.key} className={m('new-session-fact')}>
            <dt className={m('new-session-fact-key')}>{f.key}</dt>
            <dd className={m('new-session-fact-value')} title={f.value}>
              {f.mono ? <code className={m('new-session-fact-code')}>{f.value}</code> : f.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** Delete-session confirmation body. Layout (top to bottom):
 *    1. Hero band — alert-triangle + eyebrow + heading
 *    2. Subject card — replica of the SessionCard shape so the user
 *       sees exactly which session is being deleted
 *    3. Active-session banner (only when target is active)
 *    4. Consequences list — session log / transcript / history
 *    5. Footer note — "此操作无法撤销" */
function DeleteSessionBody({ session: s }: { session: Session }): React.JSX.Element {
  const t = useT(NS)
  return (
    <div className={m('delete-session-body')}>
      <div className={m('delete-session-hero')}>
        <div className={m('delete-session-hero-icon')} aria-hidden>
          <Icon name="alert-triangle" size={24} />
        </div>
        <div className={m('delete-session-hero-text')}>
          <span className={m('delete-session-hero-eyebrow')}>DESTRUCTIVE ACTION</span>
          <strong className={m('delete-session-hero-title')}>
            {t('delete.headingBefore')} <code className={m('delete-session-hero-id')}>{s.id}</code>{t('delete.headingAfter')}
          </strong>
        </div>
      </div>

      <div className={m(`delete-session-subject${s.active ? ' is-active-target' : ''}`)}>
        <div className={m('delete-session-subject-row')}>
          <span className={m('delete-session-subject-dot')} aria-hidden />
          <div className={m('delete-session-subject-id-block')}>
            <div className={m('delete-session-subject-id-row')}>
              <strong>{s.id}</strong>
              {s.active ? <span className={m('delete-session-live-tag')}>{t('delete.liveTag')}</span> : null}
            </div>
            <div className={m('delete-session-subject-sub')}>
              <span>{(s.boundPersona ?? s.persona) || t('delete.unboundPersona')}</span>
              <span className={m('delete-session-subject-sep')}>·</span>
              <span>{s.model || t('delete.defaultModel')}</span>
            </div>
          </div>
        </div>
      </div>

      {s.active ? (
        <div className={m('delete-session-active-banner')}>
          <span className={m('delete-session-active-banner-icon')} aria-hidden>
            ⚡
          </span>
          <div className={m('delete-session-active-banner-body')}>
            <strong>{t('delete.activeTitle')}</strong>
            <span>{t('delete.activeHint')}</span>
          </div>
        </div>
      ) : null}

      <ul className={m('delete-session-consequences')}>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="folder" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>{t('delete.archiveTitle')}</strong>
            <span>{t('delete.archiveHint')}</span>
          </div>
        </li>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="database" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>{t('delete.unbindTitle')}</strong>
            <span>{t('delete.unbindHint')}</span>
          </div>
        </li>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="message-square" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>{t('delete.keepTitle')}</strong>
            <span>{t('delete.keepHint')}</span>
          </div>
        </li>
      </ul>

      <div className={m('delete-session-finale')}>{t('delete.irreversible')}</div>
    </div>
  )
}

/** Session-card skeleton — matches the real .session-card layout
 *  (id block + bars + foot + actions) with staggered shimmer. The bones
 *  are shared <Skeleton> primitives, so its shimmer is the same language
 *  as every other loading surface. */
function SessionCardSkeleton({ delay }: { delay: number }): React.JSX.Element {
  return (
    <div
      className={m('session-card-sk is-skeleton')}
      role="presentation"
      style={{ '--row-delay': `${delay}ms` } as React.CSSProperties}
    >
      <div className={m('session-card-id')}>
        <Skeleton variant="circle" height={10} delay={delay} />
        <div className={m('session-card-id-block')}>
          <Skeleton height={13} width={100} delay={delay + 40} />
          <Skeleton height={10} width={140} delay={delay + 80} style={{ marginTop: 5 }} />
        </div>
      </div>
      <div className={m('kind-bars')}>
        <Skeleton height={8} width={300} radius={4} delay={delay + 50} />
        <Skeleton height={19} width={170} radius={4} delay={delay + 80} />
      </div>
      <div className={m('session-card-foot')}>
        <Skeleton variant="circle" height={56} delay={delay + 60} />
        <Skeleton height={9} width={30} delay={delay + 90} />
      </div>
      <div className={m('session-card-actions')}>
        <Skeleton height={24} width={44} radius={6} delay={delay + 70} />
        <Skeleton height={24} width={44} radius={6} delay={delay + 100} />
      </div>
    </div>
  )
}

/** Loading placeholder — as many cards as fill the visible panel, so a
 *  tall panel never shows a short list of bones on top of empty space.
 *  40ms cascade so they arrive in sequence instead of as one block. */
function SessionsLoading(): React.JSX.Element {
  const t = useT(NS)
  const rowPx = useNarrowCard() ? SESSION_ROW_PX_NARROW : SESSION_ROW_PX
  // min 1, not the primitive's 2: at the console's 480px minimum only one card
  // fits, and a floor above the measured fit is what makes a placeholder scroll.
  const [n, ref] = useAdaptiveCount({ rowHeight: rowPx, min: 1, singleColumn: true, measurePitch: true })
  return (
    <div ref={ref} className={m('sessions-grid')} role="status" aria-label={t('panel.loading')}>
      {Array.from({ length: n }, (_, i) => (
        <SessionCardSkeleton key={i} delay={i * 40} />
      ))}
    </div>
  )
}
