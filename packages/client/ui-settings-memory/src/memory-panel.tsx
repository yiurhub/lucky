// Memory browser — L1 atoms → L2 scenes → L3 profile/persona.
//
// The page mirrors TencentDB Agent Memory's layered model rather than drawing
// one flat force graph: the layer tabs are the filters, the SVG below is the
// same hierarchy with traceable membership edges, and the right rail exposes
// the blocks without opening the graph canvas.
import { useEffect, useMemo, useState } from 'react'
import { animate } from 'animejs'
import { useQuery } from '@tanstack/react-query'
import { getApiBaseUrl } from '@lucky/client-runtime/apis/base.js'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { Button, EmptyState, Icon, NavTabs, Skeleton, type NavItem } from '@lucky/ui-primitives'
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

const m = makeScoped(css)

async function fetchGraph(sid: string): Promise<MemoryGraphPayload> {
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/memory/graph?session=${encodeURIComponent(sid)}`)
  if (!res.ok) throw new Error(`memory/graph ${res.status}`)
  return (await res.json()) as MemoryGraphPayload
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
  const items: Array<NavItem<'all' | `${MemoryLayer}`>> = [
    { value: 'all', label: '全部', trailing: <Count value={graph.layers.atoms + graph.layers.scenes + graph.layers.personas} /> },
    { value: '3', label: 'L3 画像', trailing: <Count value={graph.layers.personas} /> },
    { value: '2', label: 'L2 场景', trailing: <Count value={graph.layers.scenes} /> },
    { value: '1', label: 'L1 原子', trailing: <Count value={graph.layers.atoms} /> },
  ]
  return (
    <div className={m('memory-summary')}>
      <NavTabs
        variant="cards"
        items={items}
        active={focus === 'all' ? 'all' : `${focus}`}
        onChange={(v) => { onFocus(v === 'all' ? 'all' : Number(v) as MemoryLayer) }}
      />
      <div className={m('memory-budget')}>
        <Budget label="MEMORY" target={payload.memory} />
        <Budget label="USER" target={payload.user} />
        <span className={m('memory-budget-session')}>会话 {payload.sessionId}</span>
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
  return (
    <aside className={m('memory-side')}>
      <div className={m('memory-side-head')}>
        <span className={m(`memory-side-badge is-l${detail.layer}`)}>
          <i className={m('memory-side-badge-dot')} aria-hidden />
          <Icon name={KIND_ICON[detail.kind] ?? 'info'} size={11} />
          {LAYER_META[detail.layer].label} · {KIND_LABEL[detail.kind]}
        </span>
        <button type="button" className="ui-modal-close" onClick={onClose} aria-label="关闭详情">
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
          <span className={m('memory-bar-label')}>{detail.charCount}/{detail.charLimit} 字符</span>
        </div>
      )}
      <div className={m('memory-side-divider')} aria-hidden />
      {detail.text ? (
        <div className={m('memory-side-text')}>{detail.text}</div>
      ) : (
        <div className={m('memory-side-text is-empty')}>（无正文 — 关系锚点节点）</div>
      )}
    </aside>
  )
}

/** The no-selection rail is the readable index of the same graph: L3 on top,
 *  L2 scenes in the middle, L1 atoms below. It makes the hierarchy usable
 *  without hunting small canvas nodes. */
function SceneRail({ graph, onSelect }: { graph: MemoryGraph; onSelect: (id: string) => void }): React.JSX.Element {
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
        <span className={m('memory-rail-kicker')}>记忆索引</span>
        <span className={m('memory-rail-count')}>{graph.nodes.length}</span>
      </div>
      <p className={m('memory-rail-note')}>从 L3 画像向下展开场景，再落到可追溯的 L1 原子。</p>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>L3 画像</span><span>{graph.layers.personas}</span>
        </div>
        {layer(3).map(n => railButton(n, n.kind === 'persona' ? '角色' : '用户画像'))}
      </div>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>L2 场景</span><span>{graph.layers.scenes}</span>
        </div>
        {scenes.map(n => railButton(n, n.detail.meta ?? '', n.atomTotal ?? children(n.id)))}
      </div>

      <div className={m('memory-rail-section')}>
        <div className={m('memory-rail-section-head')}>
          <span>L1 原子</span><span>{graph.layers.atoms}</span>
        </div>
        {layer(1).map(n => railButton(n, KIND_LABEL[n.kind]))}
      </div>
    </aside>
  )
}

export function MemoryPanel(): React.JSX.Element {
  const [selected, setSelected] = useState<string | null>(null)
  const [focus, setFocus] = useState<'all' | MemoryLayer>('all')
  const [distilling, setDistilling] = useState(false)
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
  const graph = useMemo(() => (payload ? buildGraph(payload) : null), [payload])
  const selectedNode = graph?.nodes.find(n => n.id === selected) ?? null
  const loadError = error instanceof Error ? error.message : null
  const allEmpty = graph !== null && graph.nodes.length === 0
  async function distill(): Promise<void> {
    setDistilling(true)
    try {
      const base = await getApiBaseUrl()
      const res = await fetch(`${base}/api/v1/memory/distill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string; scenes?: unknown[]; profile?: unknown[] }
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      await refetch()
      bus.emit('ui:toast', {
        text: `记忆整理完成 · ${body.scenes?.length ?? 0} 个场景 · ${body.profile?.length ?? 0} 条画像`,
        durationMs: 5000,
      })
    } catch (e) {
      bus.emit('ui:toast', {
        text: `整理失败：${e instanceof Error ? e.message : String(e)}`,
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
          <h3>记忆</h3>
          <span className="panel-page-sub">
            L1 原子 → L2 场景 → L3 画像 · 按会话隔离，user 全局共用
          </span>
        </div>
        <div className="panel-page-actions">
          <Button variant="secondary" disabled={distilling} onClick={() => void distill()}>
            {distilling ? '整理中…' : '整理记忆'}
          </Button>
        </div>
      </header>

      {!payload && !loadError ? <MemoryLoading /> : null}

      {loadError && (
        <EmptyState
          variant="error"
          title="加载失败"
          hint={loadError}
          action={{ label: '重试', onClick: () => { void refetch() } }}
        />
      )}
      {payload && !payload.available && (
        <div className={m('memory-note')}>dsh 引擎尚未就绪 — 记忆数据在引擎启动后自动加载。</div>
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
          title="暂无记忆数据"
          hint="助手保存的记忆、用户画像与角色资料会按 L1 / L2 / L3 汇入这张记忆图谱。"
        />
      )}
    </section>
  )
}

/** Loading surface — the panel's own blocks at their loaded geometry, in the
 *  system's skeleton animation so it reads like every other console page. */
function MemoryLoading(): React.JSX.Element {
  return (
    <>
      <div className={m('memory-summary')} role="status" aria-label="加载记忆">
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
