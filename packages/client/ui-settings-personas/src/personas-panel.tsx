// 角色 tab — current character card + persona grid.

import { useEffect, useMemo, useRef, useState } from 'react'
import { animate } from 'animejs'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { bindSessionPersona } from '@lucky/client-runtime/apis/sessions.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { EmptyState, AdaptiveGridSkeleton } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import type { Persona } from '@lucky/contracts/types.js'
import { PersonaCreateModal } from './persona-create-modal'
import css from './personas-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'

const m = makeScoped(css)

// Grid row pitch for the AdaptiveGridSkeleton — card height + grid gap,
// so the skeleton reserves exactly the rows the real grid will occupy.
const PERSONA_ROW_PX = 190

export function PersonasPanel(): React.JSX.Element {
  const { personas, ui } = useStores()
  const [state] = personas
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
  // up without waiting for the `personas.changed` round-trip.
  const [optimistic, setOptimistic] = useState<Persona[]>([])

  useEffect(() => {
    setOptimistic([])
  }, [state.list])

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
            NOW PLAYING
          </span>
          {currentView ? (
            <PersonaHero persona={currentView} active />
          ) : (
            <div className={m('personas-current-empty')}>
              <EmptyState variant="empty" title="还没有选角色" hint="从下方角色库挑一个,或新建一个。" />
            </div>
          )}
        </div>
      </section>

      <section className={m('personas-library')}>
        <header className={m('personas-library-head')}>
          <span className={m('personas-library-marker')}>02</span>
          <h2 className={m('personas-library-title')}>角色库</h2>
          <span className={m('personas-library-count')}>{sorted.length} 个</span>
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
              title="角色库为空"
              hint="把 persona 目录放到 ~/.lucky/characters/,或新建一个。"
              action={{ label: '+ 新增角色', onClick: () => { setCreateOpen(true) } }}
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
                      bus.emit('ui:toast', { text: `切换角色失败：${errorMessage(e)}`, durationMs: 5000 })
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
        {persona.avatar ? <img className="persona-avatar-img" src={persona.avatar} alt="" /> : <span>{initial}</span>}
      </div>
      <div className={m('persona-hero-body')} data-hero-body>
        <div className={m('persona-hero-head')}>
          <h3 className={m('persona-hero-name')}>{persona.name}</h3>
          <span className={m('persona-hero-id')}>· {persona.id}</span>
          {active ? (
            <span className={m('persona-hero-active')}>
              <span className={m('persona-hero-active-dot')} />
              ACTIVE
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
  const initial = persona.name.charAt(0).toUpperCase()
  const traits = Array.isArray(persona.traits) ? persona.traits : []
  return (
    <div
      role="button"
      tabIndex={0}
      className={m(`persona-card${active ? ' active' : ''}`)}
      style={{ '--i': index } as React.CSSProperties}
      data-stagger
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
      aria-label={`编辑 ${persona.name}`}
    >
      <div className={m('persona-card-top')}>
        {/* Round, colorless avatar — the persona's Live2D head shot when
            saved, otherwise a neutral initial. No swatch block. */}
        <div className={m('persona-card-avatar')} aria-hidden="true">
          {persona.avatar ? <img className="persona-avatar-img" src={persona.avatar} alt="" /> : <span>{initial}</span>}
        </div>
        <div className={m('persona-card-main')}>
          <h4 className={m('persona-card-name')}>{persona.name}</h4>
          <span className={m('persona-card-id')}>{persona.id}</span>
        </div>
        {active ? (
          <span className={m('persona-card-active-pill')}>
            <span className={m('persona-card-active-dot')} />
            ACTIVE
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
            title={`把 ${persona.name} 切换为当前角色`}
            aria-label={`切换到 ${persona.name}`}
          >
            <Icon name="arrow-up-right" size={12} />
            <span>切换</span>
          </button>
        )}
      </div>
      {traits.length > 0 ? (
        <div className={m('persona-card-traits')}>
          {traits.slice(0, 2).map(t => (
            <span key={t} className={m('persona-card-trait')}>
              {t}
            </span>
          ))}
          {traits.length > 2 ? <span className={m('persona-card-trait more')}>+{traits.length - 2}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

function NewPersonaTile({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <button type="button" className={m('persona-card new')} onClick={onClick}>
      <div className={m('persona-card-rail')} aria-hidden="true" />
      <div className={m('persona-card-new-glyph')} aria-hidden="true">
        <Icon name="plus" size={26} />
      </div>
      <h4 className={m('persona-card-name')}>新增角色</h4>
      <span className={m('persona-card-id')}>起一个新名字</span>
    </button>
  )
}
