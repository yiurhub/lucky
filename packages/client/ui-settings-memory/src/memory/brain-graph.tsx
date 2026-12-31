// Layered memory graph — a real L1/L2/L3 hierarchy, not a force blob.
//
// L1 atoms sit under the scene that owns them, scenes sit under the profile
// or persona they support. The SVG keeps the bands, edges and nodes in one
// 1000 × 640 coordinate space, so the visual hierarchy is real geometry rather
// than a random simulation. Motion is limited to hover/selection transitions
// plus the count-up in the page header; prefers-reduced-motion is respected.

import { useEffect, useId, useMemo, useState } from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { TextInput } from '@lucky/ui-primitives'
import css from '@lucky/ui-settings-memory/memory-panel.module.css'
import { NS } from '@lucky/ui-settings-memory/locales.js'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import {
  KIND_LABEL,
  LAYER_META,
  type GraphLink,
  type GraphNode,
  type MemoryGraph,
  type MemoryLayer,
} from './graph'

const m = makeScoped(css)

const W = 1000
const H = 640

interface Props {
  graph: MemoryGraph
  sessionId: string
  selected: string | null
  focusLayer: MemoryLayer | null
  onSelect: (id: string | null) => void
}

interface SearchHit {
  layer: 'L1' | 'L2' | 'L3'
  id: string
  text: string
  source: string
  scene?: string
  score: number
}

/** Curved edge from the child (lower) to its parent (upper). A relation edge
 *  between scenes bows sideways so it reads as a sibling, not a hierarchy. */
function edgePath(a: GraphNode, b: GraphNode, relation: GraphLink['relation']): string {
  if (relation === 'relate') {
    const lift = 42
    return `M ${a.x} ${a.y} C ${a.x} ${a.y - lift}, ${b.x} ${b.y - lift}, ${b.x} ${b.y}`
  }
  const lift = Math.max(24, Math.abs(a.y - b.y) * 0.42)
  return `M ${a.x} ${a.y} C ${a.x} ${a.y - lift}, ${b.x} ${b.y + lift}, ${b.x} ${b.y}`
}

function edgeClass(relation: GraphLink['relation']): string {
  return relation === 'support' ? 'is-support' : relation === 'relate' ? 'is-relate' : 'is-member'
}

function nodeClass(n: GraphNode): string {
  return `memory-graph-node is-l${n.layer} is-${n.kind}`
}

export function BrainGraph({ graph, sessionId, selected, focusLayer, onSelect }: Props): React.JSX.Element {
  const t = useT(NS)
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [hovered, setHovered] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [matchIdx, setMatchIdx] = useState(0)
  const [apiHits, setApiHits] = useState<SearchHit[] | null>(null)
  const [apiError, setApiError] = useState(false)

  const nodes = graph.nodes
  const byId = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes])
  const links = useMemo(
    () => graph.links.filter(l => byId.has(l.source) && byId.has(l.target)),
    [graph, byId],
  )

  const active = hovered ?? selected
  const adjacent = useMemo(() => {
    if (!active) return null
    const set = new Set<string>([active])
    for (const l of links) {
      if (l.source === active) set.add(l.target)
      else if (l.target === active) set.add(l.source)
    }
    return set
  }, [active, links])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return [] as GraphNode[]
    return nodes.filter(
      n =>
        n.name.toLowerCase().includes(q) ||
        n.detail.title.toLowerCase().includes(q) ||
        n.detail.text.toLowerCase().includes(q),
    )
  }, [query, nodes])
  const currentMatch = matches.length ? matches[matchIdx % matches.length] : null
  const matchIds = useMemo(() => new Set(matches.map(n => n.id)), [matches])

  // The page's search answers from the same layered index the memory_search
  // tool uses; the local matcher above only drives canvas highlights.
  useEffect(() => {
    const q = query.trim()
    setApiHits(null)
    setApiError(false)
    if (!q) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const body = await invoke<{ hits?: SearchHit[] }>('memory.search', { session: sessionId, q, limit: 6 })
          if (!controller.signal.aborted) setApiHits(Array.isArray(body.hits) ? body.hits : [])
        } catch {
          if (!controller.signal.aborted) setApiError(true)
        }
      })()
    }, 260)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, sessionId])

  const jumpHit = (hit: SearchHit): void => {
    const node = nodes.find(n =>
      n.detail.title === hit.text
      || n.name === hit.text
      || n.detail.text.includes(hit.text)
      || (hit.scene !== undefined && n.name === hit.scene),
    )
    if (node) onSelect(node.id)
  }

  const childrenOf = (id: string): number => links.filter(l => l.target === id && l.relation === 'member').length
  const select = (id: string | null): void => { onSelect(id) }
  const step = (delta: number): void => {
    if (!nodes.length) return
    const i = nodes.findIndex(n => n.id === selected)
    if (i < 0) {
      select(nodes[delta > 0 ? 0 : nodes.length - 1].id)
      return
    }
    select(nodes[(i + delta + nodes.length) % nodes.length].id)
  }
  const stepMatch = (): void => {
    if (!matches.length) return
    select(matches[matchIdx % matches.length].id)
    setMatchIdx((matchIdx + 1) % matches.length)
  }

  const dim = (id: string): boolean => {
    if (id === active) return false
    const layerMuted = focusLayer !== null && byId.get(id)?.layer !== focusLayer
    return layerMuted || (adjacent !== null && !adjacent.has(id))
  }
  const matched = (id: string): boolean => matchIds.has(id)
  const activeIndex = selected ? nodes.findIndex(n => n.id === selected) : -1

  return (
    <div className={m('memory-graph-wrap')}>
      <div className={m('memory-graph-toolbar')}>
        <div className={m('memory-graph-legend')} aria-hidden>
          <span className={m('is-l3')}>{LAYER_META[3].label}</span>
          <span className={m('is-l2')}>{LAYER_META[2].label}</span>
          <span className={m('is-l1')}>{LAYER_META[1].label}</span>
        </div>
        <div className={m('memory-graph-search')}>
          <TextInput
            type="text"
            clearable
            className={m('memory-graph-search-field')}
            value={query}
            placeholder={t('graph.searchPlaceholder')}
            aria-label={t('graph.searchAria')}
            onValueChange={(v) => { setQuery(v); setMatchIdx(0) }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); stepMatch() }
              else if (e.key === 'Escape') { setQuery(''); setMatchIdx(0) }
            }}
          />
          {query.trim() !== '' && (
            <span className={m('memory-graph-search-count')}>
              {matches.length ? `${(matchIdx % matches.length) + 1}/${matches.length}` : t('graph.searchNoMatch')}
            </span>
          )}
          {currentMatch && (
            <button type="button" className={m('memory-graph-search-jump')} onClick={stepMatch}>
              {t('graph.searchJump', { name: currentMatch.name })}
            </button>
          )}
          {query.trim() !== '' && (apiHits !== null || apiError) ? (
            <div className={m('memory-graph-hits')} role="listbox" aria-label={t('graph.searchResultsAria')}>
              {apiError ? (
                <span className={m('memory-graph-hit-empty')}>{t('graph.searchFailed')}</span>
              ) : apiHits && apiHits.length === 0 ? (
                <span className={m('memory-graph-hit-empty')}>{t('graph.searchEmpty')}</span>
              ) : (
                (apiHits ?? []).map(hit => (
                  <button
                    key={`${hit.layer}:${hit.id}`}
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={m('memory-graph-hit')}
                    onClick={() => { jumpHit(hit) }}
                  >
                    <span className={m('memory-graph-hit-layer')}>{hit.layer}</span>
                    <span className={m('memory-graph-hit-text')}>{hit.text}</span>
                    <span className={m('memory-graph-hit-source')}>{hit.scene ?? hit.source}</span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
      </div>

      <div
        className={m('memory-graph-canvas')}
        data-focus={focusLayer ?? 'all'}
        role="listbox"
        tabIndex={0}
        aria-label={t('graph.canvasAria', { nodes: nodes.length, links: links.length })}
        aria-activedescendant={activeIndex >= 0 ? `memory-node-${activeIndex}` : undefined}
        onKeyDown={(e) => {
          const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
          const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          if (!forward && !back && e.key !== 'Escape') return
          e.preventDefault()
          if (e.key === 'Escape') select(null)
          else step(forward ? 1 : -1)
        }}
      >
        <svg
          className={m('memory-graph-svg')}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid meet"
          role="presentation"
          onClick={() => { select(null) }}
        >
          <defs>
            <radialGradient id={`${rawId}-l3`} cx="38%" cy="34%" r="72%">
              <stop offset="0%" stopColor="var(--lucky-alias-state-business-primary)" stopOpacity=".92" />
              <stop offset="100%" stopColor="var(--lucky-alias-state-business-primary)" stopOpacity=".68" />
            </radialGradient>
            <pattern id={`${rawId}-dots`} width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="1.5" cy="1.5" r="1.1" fill="var(--lucky-alias-label-tertiary)" opacity="0.12" />
            </pattern>
          </defs>

          <rect width={W} height={H} fill={`url(#${rawId}-dots)`} />
          <line x1="24" y1="196" x2={W - 24} y2="196" className={m('memory-graph-rule')} />
          <line x1="24" y1="430" x2={W - 24} y2="430" className={m('memory-graph-rule')} />
          {([3, 2, 1] as const).map(layer => (
            <g key={layer} className={m(`memory-graph-band-label is-l${layer}`)}>
              <text x="26" y={layer === 3 ? 30 : layer === 2 ? 222 : 458} className={m('memory-graph-band-kicker')}>
                {LAYER_META[layer].label}
              </text>
              <text x="26" y={layer === 3 ? 47 : layer === 2 ? 239 : 475} className={m('memory-graph-band-note')}>
                {LAYER_META[layer].note}
              </text>
            </g>
          ))}

          <g className={m('memory-graph-edges')}>
            {links.map((l) => {
              const a = byId.get(l.source)
              const b = byId.get(l.target)
              if (!a || !b) return null
              return (
                <path
                  key={`${l.source}\u0000${l.target}\u0000${l.relation}`}
                  d={edgePath(a, b, l.relation)}
                  className={m(
                    `memory-graph-edge ${edgeClass(l.relation)}${dim(l.source) || dim(l.target) ? ' is-dim' : ''}${active && (l.source === active || l.target === active) ? ' is-hot' : ''}`,
                  )}
                />
              )
            })}
          </g>

          <g className={m('memory-graph-nodes')}>
            {nodes.map((n) => {
              const common = {
                className: m(`${nodeClass(n)}${dim(n.id) ? ' is-dim' : ''}${matched(n.id) ? ' is-match' : ''}${n.id === selected ? ' is-selected' : ''}`),
                onClick: (e: React.MouseEvent) => { e.stopPropagation(); select(n.id) },
                onMouseEnter: () => { setHovered(n.id) },
                onMouseLeave: () => { setHovered(null) },
              }
              if (n.layer === 3) {
                return (
                  <g
                    key={n.id}
                    {...common}
                    transform={`translate(${n.x} ${n.y})`}
                  >
                    <circle className={m('memory-graph-halo')} r={n.size + 13} />
                    <circle className={m('memory-graph-orb')} r={n.size} fill={`url(#${rawId}-l3)`} />
                    <text className={m('memory-graph-initial')} y="6" textAnchor="middle">{n.name.slice(0, 1)}</text>
                    <text className={m('memory-graph-label')} y={n.size + 24} textAnchor="middle">{n.name}</text>
                    <text className={m('memory-graph-role')} y={n.size + 38} textAnchor="middle">{KIND_LABEL[n.kind]}</text>
                  </g>
                )
              }
              if (n.layer === 2) {
                const width = Math.min(190, Math.max(96, n.name.length * 13 + 38))
                return (
                  <g key={n.id} {...common} transform={`translate(${n.x} ${n.y})`}>
                    <rect className={m('memory-graph-scene')} x={-width / 2} y="-17" width={width} height="34" rx="17" />
                    <text className={m('memory-graph-scene-label')} textAnchor="middle" y="4">{n.name}</text>
                    <text className={m('memory-graph-scene-count')} x={width / 2 + 8} y="4">{n.atomTotal ?? childrenOf(n.id)}</text>
                  </g>
                )
              }
              return (
                <g key={n.id} {...common} transform={`translate(${n.x} ${n.y})`}>
                  <title>{n.detail.title}</title>
                  <circle className={m(`memory-graph-dot is-${n.kind}`)} r={n.size} />
                  {n.kind === 'more' ? (
                    <text className={m('memory-graph-more')} y="3.5" textAnchor="middle">{n.name}</text>
                  ) : null}
                  <text className={m('memory-graph-label')} data-layer="1" y={-n.size - 7} textAnchor="middle">{n.name}</text>
                </g>
              )
            })}
          </g>
        </svg>
        <div className={m('memory-graph-a11y')} role="presentation">
          {nodes.map((n, i) => (
            <div key={n.id} id={`memory-node-${i}`} role="option" aria-selected={n.id === selected}>
              {`${n.name} · ${KIND_LABEL[n.kind]}`}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
