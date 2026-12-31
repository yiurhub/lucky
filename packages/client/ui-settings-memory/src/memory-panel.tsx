// Memory browser — L1 atoms → L2 scenes → L3 profile/persona.
//
// The page mirrors TencentDB Agent Memory's layered model rather than drawing
// one flat force graph: the layer tabs are the filters, the SVG below is the
// same hierarchy with traceable membership edges, and the right rail exposes
// the blocks without opening the graph canvas.
import { useEffect, useMemo, useState } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { localizedError } from '@lucky/client-runtime/utils/error-text.js'
import { animate } from 'animejs'
import { useQuery } from '@tanstack/react-query'
import { getLocaleSnapshot, useT } from '@lucky/client-runtime/i18n.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { Button, EmptyState, Icon, NavTabs, RefreshButton, Skeleton, type NavItem } from '@lucky/ui-primitives'
import { useRefreshOnActivate } from '@lucky/ui-settings/panels.js'
import {
  buildGraph,
  KIND_LABEL,
  LAYER_META,
  type GraphNode,
  type GraphNodeDetail,
  type MemoryGraph,
  type MemoryGraphPayload,
  type MemoryLayer,
} from './memory/graph'
import { BrainGraph } from './memory/brain-graph'
import css from './memory-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { NS } from './locales.js'

const m = makeScoped(css)

async function fetchGraph(sid: string): Promise<MemoryGraphPayload> {
  return invoke<MemoryGraphPayload>('memory.graph', { session: sid })
}

const KIND_ICON: Record<string, Parameters<typeof Icon>[0]['name']> = {
  profile: 'nav-personas',
  persona: 'persona',
  scene: 'nav-memory',
  doc: 'file',
  memory: 'message-square',
  user: 'nav-personas',
  fact: 'tag',
  more: 'plus',
}

/** Count-up is the one piece of JS motion the SVG doesn't already carry: the
 *  layer totals settle into place instead of popping on the first poll. */
function Count({ value }: { value: number }): React.JSX.Element {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setN(value)
      return
    }
    const state = { n: 0 }
    const tween = animate(state, {
      n: value,
      duration: 520,
      ease: 'outExpo',
      modifier: Math.round,
      onUpdate: () => { setN(state.n) },
    })
    return () => { tween.pause() }
  }, [value])
  return <>{n}</>
}

function MemorySummary({
  graph,
  payload,
  focus,
  onFocus,
}: {
  graph: MemoryGraph
  payload: MemoryGraphPayload
  focus: 'all' | MemoryLayer
  onFocus: (next: 'all' | MemoryLayer) => void
}): React.JSX.Element {
  const t = useT(NS)
  const items: Array<NavItem<'all' | `${MemoryLayer}`>> = [
    { value: 'all', label: t('summary.all'), trailing: <Count value={graph.layers.atoms + graph.layers.scenes + graph.layers.personas} /> },
    { value: '3', label: LAYER_META[3].label, trailing: <Count value={graph.layers.personas} /> },
    { value: '2', label: LAYER_META[2].label, trailing: <Count value={graph.layers.scenes} /> },
    { value: '1', label: LAYER_META[1].label, trailing: <Count value={graph.layers.atoms} /> },
  ]
  return (
    <div className={m('memory-summary')}>
      <NavTabs
        variant="cards"
        items={items}
        value={focus === 'all' ? 'all' : `${focus}`}
        onValueChange={(v) => { onFocus(v === 'all' ? 'all' : Number(v) as MemoryLayer) }}
      />
      <div className={m('memory-budget')}>
        <Budget label={t('summary.memory')} target={payload.memory} />
        <Budget label={t('summary.user')} target={payload.user} />
        <span className={m('memory-budget-session')}>{t('summary.session', { id: payload.sessionId })}</span>
      </div>
    </div>
  )
}

function Budget({ label, target }: { label: string; target: MemoryGraphPayload['memory'] }): React.JSX.Element {
  const pct = Math.min(100, Math.round((target.charCount / Math.max(1, target.charLimit)) * 100))
  return (
    <div className={m('memory-budget-item')}>
      <span className={m('memory-budget-label')}>{label}</span>
      <span className={m('memory-budget-track')}>
        <i style={{ width: `${pct}%` }} />
      </span>
      <span className={m('memory-budget-value')}>{target.charCount}/{target.charLimit}</span>
    </div>
  )
}

function DetailSidebar({ detail, onClose }: { detail: GraphNodeDetail; onClose: () => void }): React.JSX.Element {
  const t = useT(NS)
  return (
    <aside className={m('memory-side')}>
      <div className={m('memory-side-head')}>
        <Tag
          tone={detail.layer === 3 ? 'info' : detail.layer === 2 ? 'neutral' : 'outline'}
          className={m('memory-side-badge')}
        >
          <Icon name={KIND_ICON[detail.kind] ?? 'info'} size={11} />
          {LAYER_META[detail.layer].label} · {KIND_LABEL[detail.kind]}
        </Tag>
        <button type="button" className="ui-modal-close" onClick={onClose} aria-label={t('detail.close')}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <h3 className={m('memory-side-title')}>{detail.title}</h3>
      {detail.meta && <p className={m('memory-side-meta')}>{detail.meta}</p>}
      {detail.traits && detail.traits.length > 0 && (
        <div className={m('memory-traits')}>
          {detail.traits.map(t => <span key={t} className={m('memory-trait')}>{t}</span>)}
        </div>
      )}
      {typeof detail.charCount === 'number' && (detail.charLimit ?? 0) > 0 && (
        <div className={m('memory-bar')}>
          <div className={m('memory-bar-track')}>
            <div
              className={m('memory-bar-fill')}
              style={{ width: `${Math.min(100, Math.round((detail.charCount / (detail.charLimit || 1)) * 100))}%` }}
            />
          </div>
          <span className={m('memory-bar-label')}>
            {t('detail.chars', { count: detail.charCount, limit: detail.charLimit })}
          </span>
        </div>
      )}
      <div className={m('memory-side-divider')} aria-hidden />
      {detail.text ? (
        <div className={m('memory-side-text')}>{detail.text}</div>
      ) : (
        <div className={m('memory-side-text is-empty')}>{t('detail.empty')}</div>
      )}
    </aside>
  )
}

/** The no-selection rail is the readable index of the same graph: L3 on top,
 *  L2 scenes in the middle, L1 atoms below. It makes the hierarchy usable
 *  without hunting small canvas nodes. */
function SceneRail({ graph, onSelect }: { graph: MemoryGraph; onSelect: (id: string) => void }): React.JSX.Element {
  const t = useT(NS)
  const layer = (n: 1 | 2 | 3): GraphNode[] => graph.nodes.filter(node => node.layer === n)
  const scenes = graph.sceneIds
    .map(id => graph.nodes.find(n => n.id === id))
    .filter((n): n is GraphNode => n !== undefined)
  const children = (id: string): number =>
    graph.links.filter(l => l.target === id && l.relation === 'member').length
  const railButton = (n: GraphNode, meta: string, trailing = 0): React.JSX.Element => (
    <button key={n.id} type="button" className={m('memory-rail-item')} onClick={() => { onSelect(n.id) }}>
      <span className={m('memory-rail-icon')} aria-hidden>
        <Icon name={KIND_ICON[n.kind] ?? 'info'} size={12} />
      </span>
      <span className={m('memory-rail-body')}>
        <span className={m('memory-rail-name')}>{n.detail.title}</span>
        <span className={m('memory-rail-meta')}>{meta}</span>
      </span>
      {trailing > 0 ? <span className={m('memory-rail-n')}>{trailing}</span> : null}
    </button>
  )
  return (
    <aside className={m('memory-side is-rail')}>
      <div className={m('memory-rail-head')}>
        <span className={m('memory-rail-kicker')}>{t('rail.title')}</span>
        <span className={m('memory-rail-count')}>{graph.nodes.length}</span>
      </div>
      <p className={m('memory-rail-note')}>{t('rail.note')}</p>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>{LAYER_META[3].label}</span><span>{graph.layers.personas}</span>
        </div>
        {layer(3).map(n => railButton(n, KIND_LABEL[n.kind]))}
      </div>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>{LAYER_META[2].label}</span><span>{graph.layers.scenes}</span>
        </div>
        {scenes.map(n => railButton(n, n.detail.meta ?? '', n.atomTotal ?? children(n.id)))}
      </div>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>{LAYER_META[1].label}</span><span>{graph.layers.atoms}</span>
        </div>
        {layer(1).map(n => railButton(n, KIND_LABEL[n.kind]))}
      </div>
    </aside>
  )
}

export function MemoryPanel(): React.JSX.Element {
  const t = useT(NS)
  const [selected, setSelected] = useState<string | null>(null)
  const [focus, setFocus] = useState<'all' | MemoryLayer>('all')
  const [distilling, setDistilling] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const { ui } = useStores()
  const [uiState] = ui
  const sid = uiState.settings?.sessionId || 'main'
  const { data, error, refetch } = useQuery({
    queryKey: ['memory', 'graph', sid],
    queryFn: () => fetchGraph(sid),
    // No interval: the graph re-reads on window focus (react-query's default)
    // and right after a consolidation; a timer here was a poll for changes the
    // panel already learns about when the user returns to it.
  })

  const payload = data ?? null
  function refreshNow(): void {
    setRefreshing(true)
    void refetch().finally(() => { setRefreshing(false) })
  }
  useRefreshOnActivate(() => { void refetch() })
  const locale = getLocaleSnapshot().locale
  const graph = useMemo(() => (payload ? buildGraph(payload) : null), [payload, locale])
  const selectedNode = graph?.nodes.find(n => n.id === selected) ?? null
  const loadError = error ? localizedError(error) : null
  const allEmpty = graph !== null && graph.nodes.length === 0
  async function distill(): Promise<void> {
    setDistilling(true)
    try {
      const body = await invoke<{ scenes?: unknown[]; profile?: unknown[] }>('memory.distill', { sessionId: sid })
      await refetch()
      bus.emit('ui:toast', {
        text: t('toast.distilled', { scenes: body.scenes?.length ?? 0, profile: body.profile?.length ?? 0 }),
        durationMs: 5000,
      })
    } catch (e) {
      bus.emit('ui:toast', {
        text: t('toast.distillFailed', { error: localizedError(e) }),
        durationMs: 6000,
      })
    } finally {
      setDistilling(false)
    }
  }

  return (
    <section className={m('memory-panel')}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>{t('panel.title')}</h3>
          <span className="panel-page-sub">
            {t('panel.subtitle')}
          </span>
        </div>
        <div className="panel-page-actions">
          <RefreshButton
            label={t('actions.refresh')}
            busyLabel={t('actions.refreshing')}
            busy={refreshing}
            onClick={refreshNow}
          />
          <Button variant="outline" disabled={distilling} loading={distilling} onClick={() => void distill()}>
            {distilling ? t('panel.distilling') : t('panel.distill')}
          </Button>
        </div>
      </header>

      {!payload && !loadError ? <MemoryLoading /> : null}

      {loadError && (
        <EmptyState
          variant="error"
          title={t('panel.loadFailed')}
          hint={loadError}
          action={{ label: t('panel.retry'), onClick: () => { void refetch() } }}
        />
      )}
      {payload && !payload.available && (
        <div className={m('memory-note')}>{t('panel.engineNotReady')}</div>
      )}

      {payload && graph && !allEmpty && (
        <>
          <MemorySummary graph={graph} payload={payload} focus={focus} onFocus={setFocus} />
          <div className={m('memory-stage')}>
            <div className={m('memory-graph-card')}>
              <BrainGraph
                graph={graph}
                sessionId={sid}
                selected={selected}
                focusLayer={focus === 'all' ? null : focus}
                onSelect={setSelected}
              />
            </div>
            {selectedNode ? (
              <DetailSidebar detail={selectedNode.detail} onClose={() => { setSelected(null) }} />
            ) : (
              <SceneRail graph={graph} onSelect={setSelected} />
            )}
          </div>
        </>
      )}

      {payload && graph && allEmpty && (
        <EmptyState
          variant="empty"
          title={t('panel.emptyTitle')}
          hint={t('panel.emptyHint')}
        />
      )}
    </section>
  )
}

/** Loading surface — the panel's own blocks at their loaded geometry, in the
 *  system's skeleton animation so it reads like every other console page. */
function MemoryLoading(): React.JSX.Element {
  const t = useT(NS)
  return (
    <>
      <div className={m('memory-summary')} role="status" aria-label={t('panel.loading')}>
        <Skeleton className={m('memory-summary-skeleton')} />
      </div>
      <div className={m('memory-stage')}>
        <div className={m('memory-graph-card is-loading')}>
          <Skeleton className={m('memory-graph-skeleton')} />
        </div>
        <aside className={m('memory-side is-rail')}>
          {[0, 1, 2].map(i => <Skeleton key={i} className={m('memory-rail-skeleton')} />)}
        </aside>
      </div>
    </>
  )
}
