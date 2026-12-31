// 角色 tab — current character card + persona grid.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { animate } from 'animejs'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { bindSessionPersona } from '@lucky/client-runtime/apis/sessions.js'
import { currentPersona, listPersonas } from '@lucky/client-runtime/apis/personas.js'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { EmptyState, AdaptiveGridSkeleton, RefreshButton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import type { Persona } from '@lucky/contracts/types.js'
import { PersonaCreateModal } from './persona-create-modal'
import css from './personas-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

const m = makeScoped(css)

// Grid row pitch for the AdaptiveGridSkeleton — card height + grid gap,
// so the skeleton reserves exactly the rows the real grid will occupy.
const PERSONA_ROW_PX = 190

export function PersonasPanel(): React.JSX.Element {
  const t = useT(NS)
  const { personas, ui } = useStores()
  const [state, dispatchPersonas] = personas
  const [uiState] = ui
  const list = Array.isArray(state.list) ? state.list : []
  const loading = state.loading
  const current = state.current ?? null
  const sessionId = uiState.settings?.sessionId || 'main'

  const [createOpen, setCreateOpen] = useState(false)
  // The persona currently being edited (null = create mode). Single
  // modal handles both — clicking a card opens it in edit mode;
  // clicking the "+ 新增角色" tile opens it in create mode.
  const [editing, setEditing] = useState<Persona | null>(null)
  // Optimistic overrides keyed by id — a saved record paints on top of the
  // store's copy until the next list refresh lands, so create/update shows
  // up without waiting for the `personas.changed` round-trip. An override
  // survives a store refresh that still carries the previous avatar URL.
  const [optimistic, setOptimistic] = useState<Persona[]>([])
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    setOptimistic(prev => prev.filter((override) => {
      const stored = state.list.find(p => p.id === override.id)
      return stored === undefined || stored.avatar !== override.avatar
    }))
  }, [state.list])

  const reload = useCallback(async (): Promise<void> => {
    const nextList = await listPersonas()
    dispatchPersonas({ type: 'set-list', list: nextList })
    const currentNext = await currentPersona(nextList)
    if (currentNext) {
      dispatchPersonas({ type: 'set-current', persona: currentNext, hasModel: state.hasModel })
    }
  }, [dispatchPersonas, state.hasModel])

  useRefreshOnActivate(() => { void reload() })

  const refresh = (): void => {
    if (refreshing) return
    setRefreshing(true)
    void reload().finally(() => { setRefreshing(false) })
  }

  const overrides = useMemo(() => new Map(optimistic.map(p => [p.id, p])), [optimistic])
  // Merge by id: an override wins over the store's copy, and an id the store
  // doesn't carry yet (a fresh create) is prepended.
  const all = useMemo(() => {
    const known = new Set(list.map(p => p.id))
    return [...optimistic.filter(p => !known.has(p.id)), ...list.map(p => overrides.get(p.id) ?? p)]
  }, [optimistic, list, overrides])
  // The hero card reads through the same overrides — an edit of the persona
  // the pet is talking to has to repaint there, not just in the grid.
  const currentView = current ? overrides.get(current.id) ?? current : null

  // Sort: current first, then alphabetical by name.
  const sorted = [...all].sort((a, b) => {
    if (currentView && a.id === currentView.id) return -1
    if (currentView && b.id === currentView.id) return 1
    return a.name.localeCompare(b.name)
  })

  function handleSaved(p: Persona): void {
    setOptimistic(prev => (prev.some(x => x.id === p.id) ? prev.map(x => (x.id === p.id ? p : x)) : [p, ...prev]))
  }

  return (
    <div className={m('personas-panel')}>
      <PersonaCreateModal
        open={createOpen || editing !== null}
        editing={editing}
        onClose={() => {
          setCreateOpen(false)
          setEditing(null)
        }}
        onCreated={handleSaved}
        onUpdated={handleSaved}
      />

      {/* Current — the live persona the pet is talking to. */}
      <section className={m('personas-current')}>
        <div className={m('personas-current-meta')}>
          <span className={m('personas-current-eyebrow')}>
            <span className={m('personas-current-eyebrow-dot')} />
            {t('current.nowPlaying')}
          </span>
          {currentView ? (
            <PersonaHero persona={currentView} active />
          ) : (
            <div className={m('personas-current-empty')}>
              <EmptyState variant="empty" title={t('current.emptyTitle')} hint={t('current.emptyHint')} />
            </div>
          )}
        </div>
      </section>

      <section className={m('personas-library')}>
        <header className={m('personas-library-head')}>
          <span className={m('personas-library-marker')}>02</span>
          <h2 className={m('personas-library-title')}>{t('library.title')}</h2>
          <span className={m('personas-library-count')}>{t('library.count', { count: sorted.length })}</span>
          <RefreshButton
            className={m('personas-library-refresh')}
            label={t('actions.refresh')}
            busyLabel={t('actions.refreshing')}
            busy={refreshing}
            onClick={refresh}
          />
        </header>

        {loading ? (
          <AdaptiveGridSkeleton
            rowHeight={PERSONA_ROW_PX}
            min={2}
            className={m('persona-grid')}
            itemClassName={m('persona-card is-skeleton')}
          />
        ) : sorted.length === 0 ? (
          <div className={m('personas-empty-wrap')}>
            <EmptyState
              variant="empty"
              title={t('library.emptyTitle')}
              hint={t('library.emptyHint')}
              action={{ label: t('library.newAction'), onClick: () => { setCreateOpen(true) } }}
            />
          </div>
        ) : (
          <div className={m('persona-grid')}>
            <NewPersonaTile onClick={() => { setCreateOpen(true) }} />
            {sorted.map((p, i) => (
              <PersonaCard
                key={p.id}
                persona={p}
                index={i}
                active={currentView?.id === p.id}
                onEdit={() => { setEditing(p) }}
                onActivate={() => {
                  if (currentView?.id === p.id) return
                  void bindSessionPersona(sessionId, p.id)
                    .then((r) => {
                      if (!r.ok) throw new Error(r.error ?? `HTTP ${r.status}`)
                    })
                    .catch((e: unknown) => {
                      bus.emit('ui:toast', { text: t('panel.switchFailed', { error: localizedError(e) }), durationMs: 5000 })
                    })
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function PersonaHero({ persona, active }: { persona: Persona; active?: boolean }): React.JSX.Element {
  const t = useT(NS)
  const initial = persona.name.charAt(0).toUpperCase()
  const traits = Array.isArray(persona.traits) ? persona.traits : []
  const heroRef = useRef<HTMLDivElement | null>(null)
  // One quiet entrance per persona: the avatar settles, the identity block
  // follows. Motion is the only thing this adds — reduced-motion skips it.
  useEffect(() => {
    const root = heroRef.current
    if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const avatar = root.querySelector('[data-hero-avatar]')
    const body = root.querySelector('[data-hero-body]')
    const tweens = [
      avatar ? animate(avatar, { opacity: [0, 1], scale: [0.94, 1], duration: 460, ease: 'outQuart' }) : null,
      body ? animate(body, { opacity: [0, 1], translateY: [10, 0], duration: 460, delay: 70, ease: 'outQuart' }) : null,
    ].filter(tween => tween !== null)
    return () => { for (const tween of tweens) tween.pause() }
  }, [persona.id])
  return (
    <div ref={heroRef} className={m(`persona-hero${active ? ' active' : ''}`)}>
      {/* Round, colorless avatar — mirrors the library cards. */}
      <div className={m('persona-hero-avatar')} aria-hidden="true" data-hero-avatar>
        {persona.avatar ? <img className="persona-avatar-img" src={persona.avatar} alt="" decoding="async" draggable={false} /> : <span>{initial}</span>}
      </div>
      <div className={m('persona-hero-body')} data-hero-body>
        <div className={m('persona-hero-head')}>
          <h3 className={m('persona-hero-name')}>{persona.name}</h3>
          <span className={m('persona-hero-id')}>· {persona.id}</span>
          {active ? (
            <span className={m('persona-hero-active')}>
              <span className={m('persona-hero-active-dot')} />
              {t('persona.active')}
            </span>
          ) : null}
        </div>
        {persona.character ? <p className={m('persona-hero-character')}>{persona.character}</p> : null}
        <div className={m('persona-hero-meta')}>
          {persona.voice ? (
            <span className={m('persona-hero-meta-item')}>
              <Icon name="mic" size={11} />
              <span>{persona.voice}</span>
            </span>
          ) : null}
          {traits.length > 0 ? (
            <span className={m('persona-hero-meta-item')}>
              <Icon name="tag" size={11} />
              <span>
                {traits.slice(0, 3).join(' · ')}
                {traits.length > 3 ? ` +${traits.length - 3}` : ''}
              </span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function PersonaCard({
  persona,
  index,
  active,
  onEdit,
  onActivate,
}: {
  persona: Persona
  index: number
  active: boolean
  onEdit: () => void
  onActivate: () => void
}): React.JSX.Element {
  const t = useT(NS)
  const initial = persona.name.charAt(0).toUpperCase()
  const traits = Array.isArray(persona.traits) ? persona.traits : []
  return (
    <div
      role="button"
      tabIndex={0}
      className={m(`persona-card${active ? ' active' : ''}`)}
      style={{ '--i': index } as React.CSSProperties}
      onClick={onEdit}
      onKeyDown={(e) => {
        // Enter / Space → edit only when the card itself owns focus; the
        // nested activate button handles its own activation.
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onEdit()
        }
      }}
      aria-label={t('persona.editAria', { name: persona.name })}
    >
      <div className={m('persona-card-top')}>
        {/* Round, colorless avatar — the persona's Live2D head shot when
            saved, otherwise a neutral initial. No swatch block. */}
        <div className={m('persona-card-avatar')} aria-hidden="true">
          {persona.avatar ? <img className="persona-avatar-img" src={persona.avatar} alt="" loading="lazy" decoding="async" draggable={false} /> : <span>{initial}</span>}
        </div>
        <div className={m('persona-card-main')}>
          <h4 className={m('persona-card-name')}>{persona.name}</h4>
          <span className={m('persona-card-id')}>{persona.id}</span>
        </div>
        {active ? (
          <span className={m('persona-card-active-pill')}>
            <span className={m('persona-card-active-dot')} />
            {t('persona.active')}
          </span>
        ) : (
          // Activate is its own button — stop-bubbles so the card
          // click (which opens edit) doesn't fire.
          <button
            type="button"
            className={m('persona-card-cta')}
            onClick={(e) => {
              e.stopPropagation()
              onActivate()
            }}
            title={t('persona.activateTitle', { name: persona.name })}
            aria-label={t('persona.activateAria', { name: persona.name })}
          >
            <Icon name="arrow-up-right" size={12} />
            <span>{t('persona.activate')}</span>
          </button>
        )}
      </div>
      {traits.length > 0 ? (
        <div className={m('persona-card-traits')}>
          {traits.slice(0, 2).map(trait => (
            <span key={trait} className={m('persona-card-trait')}>
              {trait}
            </span>
          ))}
          {traits.length > 2 ? <span className={m('persona-card-trait more')}>+{traits.length - 2}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

function NewPersonaTile({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useT(NS)
  return (
    <button type="button" className={m('persona-card new')} onClick={onClick}>
      <div className={m('persona-card-rail')} aria-hidden="true" />
      <div className={m('persona-card-new-glyph')} aria-hidden="true">
        <Icon name="plus" size={26} />
      </div>
      <h4 className={m('persona-card-name')}>{t('tile.title')}</h4>
      <span className={m('persona-card-id')}>{t('tile.hint')}</span>
    </button>
  )
}
