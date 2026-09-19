import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
// Sessions — top-level nav tab. Lists every session from
// `sessions:list`, opens the dsh agents window on row click.
// Sub-components live in `./sessions/`; this file is the orchestrator.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AsyncContent, Button, Dropdown, Modal, Skeleton, TextInput, useAdaptiveCount } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import { openSessionInDsh, visibleSessions } from '@lucky/client-runtime/apis/sessions.js'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { connectEvents, getModelCatalog, invalidateSettingsCache, setSessionModel } from '@lucky/client-runtime/core/api-client.js'
import type { Persona } from '@lucky/contracts/types.js'
import { SessionCard } from './sessions/session-card'
import type { Session } from './sessions/shared'
import css from './sessions-panel.module.css'
import { makeScoped } from './scoped'

const m = makeScoped(css)

// Row pitch of a real session card (its box + the grid gap), for the
// adaptive count that keeps the loading list the height of the visible
// panel. Calibrated to the card the bones stand in for, not to the bones,
// or the list overshoots the placeholder the moment it lands. The card
// stacks to one column below 720px, so the pitch follows its breakpoint —
// counting at the wide pitch there overshoots by more than twice.
const SESSION_ROW_PX = 111
const SESSION_ROW_PX_NARROW = 291
const NARROW_CARD_QUERY = '(max-width: 720px)'

/** Floor on the spacing between two list reads. The socket below fires once
 *  per dsh projection change — many per second while a turn runs — and a read
 *  per event puts a burst of overlapping requests on the list route. */
const REFRESH_MIN_MS = 400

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
  const { ui, personas: personasStore, health } = useStores()
  const [healthState] = health
  const [uiState] = ui
  const [personasState] = personasStore
  // Backend's `s.active` is always false here (live2d never calls
  // /bind), so derive the active row from the renderer's settings
  // store instead.
  const activeSessionId = uiState.settings?.sessionId ?? null
  const [sessions, setSessions] = useState<Session[] | null>(null)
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
  const [deleting, setDeleting] = useState(false)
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
        const list = await window.lucky.sessions.list()
        if (gen !== writeGen.current) return
        setSessions(Array.isArray(list) ? list.filter((s): s is Session => typeof s.id === 'string') : [])
      } catch (e) {
        if (gen !== writeGen.current) return
        setLoadError(e instanceof Error ? errorMessage(e) : String(e))
        setSessions([])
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
  useEffect(() => {
    if (healthState.state !== 'live') return
    void refresh()
    // refresh() is re-created per render; the health verdict is the trigger.
  }, [healthState.state])

  // Model choices for the per-session pickers: dsh's own catalog, the list its
  // picker renders. Only routes dsh reports — a session's selection is a
  // concrete route (dsh's picker has no "clear" either), and lucky's global
  // default is a separate setting. Re-read when a provider config or the host
  // moves; a failed read keeps the last known list rather than emptying it.
  const [modelItems, setModelItems] = useState<{ value: string; label: string; sub?: string }[]>([])
  async function loadCatalog(): Promise<void> {
    const catalog = await getModelCatalog()
    if (!catalog) return
    setModelItems(
      catalog.groups.flatMap(g => g.models.map(mm => ({ value: `${g.id}/${mm.id}`, label: mm.name, sub: g.name }))),
    )
  }
  useEffect(() => {
    void loadCatalog()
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
      if (!document.hidden) void refresh()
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
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }, [activeSessionId, activeInList])

  async function createSession(): Promise<void> {
    const id = newId.trim()
    if (!id) return
    await window.lucky.sessions.create({ id, persona: newPersona })
    setShowNew(false)
    setNewId('')
    // dsh's create flow opens what it created; a fresh session holds no turn,
    // so without the same step dsh's visibility rule would hide it immediately.
    await bind(id)
  }

  async function bind(id: string): Promise<void> {
    // Two writes — sessions.bind (backend `_activeId` for IPC consumers)
    // and settings.update (what the renderer reads on next render). Both
    // so either consumer stays in sync.
    await window.lucky.sessions.bind(id)
    await window.lucky.settings.update({ sessionId: id })
    invalidateSettingsCache()
    await refresh(true)
  }

  /** Rebind one session's persona without touching the active session —
   *  the session's own card row in config.json's personas map is the only
   *  thing that moves. */
  async function bindSessionPersona(id: string, personaId: string): Promise<void> {
    await window.lucky.sessions.bindPersona(id, personaId)
    await refresh(true)
  }

  /** Rebind one session's model — dsh's own selection, so dsh's picker and
   *  the session's next request follow. */
  async function bindSessionModel(id: string, modelId: string): Promise<void> {
    await setSessionModel(id, modelId)
    await refresh(true)
  }

  function remove(id: string): void {
    // Look up the full Session so the confirmation modal can show
    // id + persona + model in a recognisable preview (and warn when
    // the user is about to delete the currently-active session).
    const target = sessions?.find(s => s.id === id) ?? null
    setPendingDelete(target)
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete || deleting) return
    const { id } = pendingDelete
    setDeleting(true)
    try {
      await window.lucky.sessions.delete(id)
      // Gone on the backend — drop the row now rather than waiting on the
      // re-read, which the write generation keeps from reviving it.
      setSessions(prev => prev?.filter(s => s.id !== id) ?? prev)
      setPendingDelete(null)
      await refresh(true)
    } finally {
      setDeleting(false)
    }
  }

  // Active session leads the list, then by updatedAt desc — the most
  // recently used session stays at the top even when it isn't the
  // active one. `active` is recomputed from `activeSessionId` because
  // the backend's `s.active` is always false in this code path.
  const ordered = useMemo(() => {
    if (!sessions) return null
    // dsh's own visibility rule — dsh opened a session that never started a
    // turn as its "new session" row, so it does not surface here as a
    // conversation that never happened.
    const listed = visibleSessions(sessions, activeSessionId)
    const enriched = listed.map(s => ({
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
            <h3>会话</h3>
            <span className="panel-page-sub">
              {ordered ? `${ordered.length} 个会话 · 点击卡片在 dsh 中打开` : undefined}
            </span>
          </div>
          <div className="panel-page-actions">
            <Button variant="primary" onClick={() => { setShowNew(true) }}>
              + 新建会话
            </Button>
          </div>
        </header>
        <AsyncContent
          data={ordered}
          error={loadError}
          isEmpty={l => l.length === 0}
          emptyTitle="还没有会话"
          emptyHint="点击右上角「+ 新建会话」"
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
                      // The navigation request goes first so the dsh page's next
                      // poll already carries it; the window opens either way. A
                      // bridge that is absent or still booting leaves today's
                      // behaviour — open the agents window — untouched.
                      void openSessionInDsh(s.id)
                      void window.lucky.window.open('agents')
                    }}
                    onBind={() => void bind(s.id)}
                    onBindPersona={personaId => void bindSessionPersona(s.id, personaId)}
                    onBindModel={modelId => void bindSessionModel(s.id, modelId)}
                    onRemove={() => { remove(s.id) }}
                  />
                </div>
              ))}
            </div>
          )}
        </AsyncContent>
      </section>

      <Modal
        open={showNew}
        title=""
        confirmLabel="创建会话"
        confirmVariant="primary"
        onConfirm={() => void createSession()}
        onClose={() => { setShowNew(false) }}
      >
        <NewSessionForm
          newId={newId}
          setNewId={setNewId}
          newPersona={newPersona}
          setNewPersona={setNewPersona}
          personas={personas}
        />
      </Modal>

      <Modal
        open={pendingDelete !== null}
        title={
          <span className="shell-header">
            <span className="shell-header-eyebrow">DELETE</span>
            <span className="shell-header-id">删除会话？</span>
          </span>
        }
        confirmLabel={deleting ? '删除中…' : '确认删除'}
        confirmVariant="danger"
        onConfirm={() => void confirmDelete()}
        onClose={() => {
          if (!deleting) setPendingDelete(null)
        }}
      >
        {pendingDelete ? <DeleteSessionBody session={pendingDelete} /> : null}
      </Modal>
    </>
  )
}

/** "新建会话" modal — header + two stacked fields + a live preview
 *  line. The Modal primitive provides the confirm / cancel pair. */
function NewSessionForm({
  newId,
  setNewId,
  newPersona,
  setNewPersona,
  personas,
}: {
  newId: string
  setNewId: (v: string) => void
  newPersona: string
  setNewPersona: (v: string) => void
  personas: Persona[]
}): React.JSX.Element {
  const trimmed = newId.trim()
  const selectedPersona = personas.find(p => p.id === newPersona)

  return (
    <div className={m('new-session-form')}>
      <header className={m('new-session-head')}>
        <h2 className={m('new-session-title')}>新建会话</h2>
        <p className={m('new-session-desc')}>给 LLM 一个独立的对话线程。可以绑定 persona,也可以不绑。</p>
      </header>

      <div className={m('new-session-fields')}>
        <label className={m('new-session-field')} htmlFor="new-session-id">
          <span className={m('new-session-field-label')}>ID</span>
          <TextInput
            id="new-session-id"
            value={newId}
            placeholder="例如 work / journal / research"
            onChange={setNewId}
          />
        </label>

        <label className={m('new-session-field')} htmlFor="new-session-persona">
          <span className={m('new-session-field-label')}>Persona</span>
          <Dropdown
            block
            value={newPersona}
            onChange={setNewPersona}
            disabled={personas.length === 0}
            placeholder={personas.length === 0 ? '（后端暂无 persona）' : '不绑定 persona'}
            items={personas.map(p => ({ value: p.id, label: p.name, sub: p.id }))}
          />
          {selectedPersona ? (
            <div className={m('new-session-persona-note')}>
              <span className={m('new-session-persona-label')}>{selectedPersona.name}</span>
              {selectedPersona.voice ? (
                <span className={m('new-session-persona-voice')}>声音 · {selectedPersona.voice}</span>
              ) : null}
            </div>
          ) : null}
        </label>
      </div>

      <div className={m('new-session-preview')}>
        <span className={m('new-session-preview-label')}>将创建会话</span>
        <code className={m('new-session-preview-id')}>{trimmed || '—'}</code>
      </div>
    </div>
  )
}

/** Delete-session confirmation body. Layout (top to bottom):
 *    1. Hero band — alert-triangle + eyebrow + heading
 *    2. Subject card — replica of the SessionCard shape so the user
 *       sees exactly which session is being deleted
 *    3. Active-session banner (only when target is active)
 *    4. Consequences list — directory / checkpoint / history
 *    5. Footer note — "此操作无法撤销" */
function DeleteSessionBody({ session: s }: { session: Session }): React.JSX.Element {
  return (
    <div className={m('delete-session-body')}>
      <div className={m('delete-session-hero')}>
        <div className={m('delete-session-hero-icon')} aria-hidden>
          <Icon name="alert-triangle" size={24} />
        </div>
        <div className={m('delete-session-hero-text')}>
          <span className={m('delete-session-hero-eyebrow')}>DESTRUCTIVE ACTION</span>
          <strong className={m('delete-session-hero-title')}>
            删除会话 <code className={m('delete-session-hero-id')}>{s.id}</code> ？
          </strong>
        </div>
      </div>

      <div className={m(`delete-session-subject${s.active ? ' is-active-target' : ''}`)}>
        <div className={m('delete-session-subject-row')}>
          <span className={m('delete-session-subject-dot')} aria-hidden />
          <div className={m('delete-session-subject-id-block')}>
            <div className={m('delete-session-subject-id-row')}>
              <strong>{s.id}</strong>
              {s.active ? <span className={m('delete-session-live-tag')}>当前活跃</span> : null}
            </div>
            <div className={m('delete-session-subject-sub')}>
              <span>{(s.boundPersona ?? s.persona) || '未绑定 persona'}</span>
              <span className={m('delete-session-subject-sep')}>·</span>
              <span>{s.model || '默认模型'}</span>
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
            <strong>这是当前活跃会话</strong>
            <span>删除后，桌面宠物会暂时没有绑定的 session，需要重新创建或绑定一个。</span>
          </div>
        </div>
      ) : null}

      <ul className={m('delete-session-consequences')}>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="folder" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>从 dsh 归档</strong>
            <span>所有 dsh 界面不再列出这个会话，正在跑的这一轮会断开</span>
          </div>
        </li>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="database" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>清除 lucky 侧绑定</strong>
            <span>config.json 的 persona 绑定、会话列表状态、网关会话绑定</span>
          </div>
        </li>
        <li>
          <span className={m('delete-session-consequences-icon')} aria-hidden>
            <Icon name="message-square" size={14} />
          </span>
          <div className={m('delete-session-consequences-text')}>
            <strong>日志与用量不删</strong>
            <span>会话日志留在 $DSH_HOME，用量留在 ~/.lucky/usage.db</span>
          </div>
        </li>
      </ul>

      <div className={m('delete-session-finale')}>此操作无法撤销。</div>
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
  const rowPx = useNarrowCard() ? SESSION_ROW_PX_NARROW : SESSION_ROW_PX
  // min 1, not the primitive's 2: at the console's 480px minimum only one card
  // fits, and a floor above the measured fit is what makes a placeholder scroll.
  const [n, ref] = useAdaptiveCount({ rowHeight: rowPx, min: 1, singleColumn: true })
  return (
    <div ref={ref} className={m('sessions-grid')} role="status" aria-label="加载会话中">
      {Array.from({ length: n }, (_, i) => (
        <SessionCardSkeleton key={i} delay={i * 40} />
      ))}
    </div>
  )
}
