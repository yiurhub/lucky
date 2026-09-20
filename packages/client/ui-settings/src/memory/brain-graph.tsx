// Force-directed brain map — echarts graph series on echarts/core (tree-
// shaken: GraphChart + Tooltip + Legend + CanvasRenderer; the shared
// vendor-charts chunk already carries echarts).
//
// Visual system (all hues derived from --dsw-* tokens, alpha-tinted in JS —
// no invented hexes): anchor nodes (hubs / personas) carry a soft gradient
// core + glow ring and always-on labels; content nodes are flat solid cores
// with hairline rings whose labels yield to hover. Edges are weight-tiered
// bezier curves; focus rides emphasis.focus adjacency (non-neighborhood
// blurs to ~15%). The toolbar (search / category chips / zoom) is plain
// HTML driving dispatchAction + option merges — data updates merge so the
// force layout is never restarted by a poll.
//
// The simulation is the one piece of motion the CSS media query cannot reach,
// so a reduced motion request walks it out inside the update instead of
// ticking it frame by frame. The canvas is a single tab stop over a visually
// hidden option list, so every node is reachable without a pointer.
import { useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts/core'
import { GraphChart } from 'echarts/charts'
import { LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsType } from 'echarts/core'
import { hexToRgba } from '../usage/shared'
import css from '../memory-panel.module.css'
import { makeScoped } from '../scoped'
import { KIND_LABEL, type GraphNode, type MemoryGraph, type NodeKind } from './graph'

const m = makeScoped(css)

echarts.use([GraphChart, LegendComponent, TooltipComponent, CanvasRenderer])

interface Props {
  graph: MemoryGraph
  selected: string | null
  onSelect: (id: string | null) => void
}

interface GraphColors {
  hub: string
  memory: string
  user: string
  doc: string
  fact: string
  persona: string
  label: string
  labelStrong: string
  edge: string
  surface: string
}

const kindColor = (c: GraphColors, k: NodeKind): string => c[k]

/** Theme colours, re-read whenever the theme mutates `body`: the dsh sheet
 *  declares its colour tokens there rather than on `:root`, so a dark-mode
 *  flip and a community theme's inline overrides both arrive as attribute
 *  changes on that element. */
function useGraphColors(): GraphColors {
  const [rev, setRev] = useState(0)
  useEffect(() => {
    const mo = new MutationObserver(() => { setRev(n => n + 1) })
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
    return () => { mo.disconnect() }
  }, [])
  return useMemo(() => {
    const s = getComputedStyle(document.body)
    // hexToRgba only parses #rrggbb — non-hex token values fall back.
    const v = (name: string, fb: string): string => {
      const raw = s.getPropertyValue(name).trim()
      return /^#?[0-9a-fA-F]{6}$/.test(raw) ? `#${raw.replace('#', '')}` : fb
    }
    return {
      hub: v('--dsw-static-neutral-500', '#7f8287'),
      memory: v('--dsw-alias-state-business-primary', '#4176e6'),
      user: v('--dsw-static-blue-500', '#3b82f6'),
      doc: v('--dsw-static-deepseek-500', '#4176e6'),
      fact: v('--dsw-static-green-500', '#22c55e'),
      persona: v('--dsw-static-amber-500', '#f59e0b'),
      label: v('--dsw-alias-label-tertiary', '#81858c'),
      labelStrong: v('--dsw-alias-label-primary', '#0f1115'),
      edge: v('--dsw-alias-label-tertiary', '#81858c'),
      surface: v('--dsw-alias-bg-layer-1', '#ffffff'),
    }
  }, [rev])
}

const CATEGORY_ORDER: NodeKind[] = ['hub', 'memory', 'user', 'doc', 'fact', 'persona']
/** Leaf labels yield to hover; anchors and busy nodes keep theirs. */
const LABEL_ALWAYS = new Set<NodeKind>(['hub', 'persona'])
const LABEL_DEGREE = 4

/** Edge weight → width/opacity tiers (1 shared token … many). */
function edgeStyle(weight: number): { width: number; opacity: number } {
  if (weight >= 4) return { width: 2.4, opacity: 0.5 }
  if (weight >= 2) return { width: 1.6, opacity: 0.35 }
  return { width: 1, opacity: 0.22 }
}

/** Tooltip formatter renders HTML — node titles/bodies are raw content, so
 *  they escape before interpolation; long bodies clamp to keep the card
 *  inside the canvas even on unbroken CJK/URL runs. */
const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const clampText = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Anchor nodes get a gradient core + glow ring; content nodes a flat core. */
function nodeVisual(n: GraphNode, color: string, surface: string): Record<string, unknown> {
  const anchor = n.kind === 'hub' || n.kind === 'persona'
  if (anchor) {
    return {
      itemStyle: {
        color: {
          type: 'radial',
          x: 0.4,
          y: 0.35,
          r: 0.9,
          colorStops: [
            { offset: 0, color: hexToRgba(color, 0.95) },
            { offset: 1, color: hexToRgba(color, 0.55) },
          ],
        },
        borderColor: surface,
        borderWidth: 2,
        shadowBlur: n.kind === 'hub' ? 16 : 10,
        shadowColor: hexToRgba(color, 0.45),
      },
    }
  }
  return {
    itemStyle: { color, borderColor: surface, borderWidth: 1.2, shadowBlur: 4, shadowColor: hexToRgba(color, 0.25) },
  }
}

/** Hidden categories are written into the option so a rebuild always agrees
 *  with the chip row; a chip press still applies instantly by action, since a
 *  full setOption would re-run the simulation stages. */
function legendSelected(offKinds: Set<NodeKind>): Record<string, boolean> {
  return Object.fromEntries(CATEGORY_ORDER.map(k => [KIND_LABEL[k], !offKinds.has(k)]))
}

function buildOption(
  graph: MemoryGraph,
  c: GraphColors,
  animate: boolean,
  offKinds: Set<NodeKind>,
): echarts.EChartsCoreOption {
  return {
    legend: { show: false, data: CATEGORY_ORDER.map(k => KIND_LABEL[k]), selected: legendSelected(offKinds) },
    tooltip: {
      confine: true,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.edge,
      textStyle: { color: c.label, fontSize: 12 },
      extraCssText:
        'max-width: 280px; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; border-radius: 8px; box-shadow: var(--dsw-elevation-prominent);',
      formatter: (p: { dataType?: string; data?: { detail?: { title?: string; text?: string } } }) => {
        const d = p.data?.detail
        if (!d) return ''
        const title = `<div style="font-weight:600;color:${c.labelStrong}">${escHtml(clampText(d.title ?? '', 64))}</div>`
        const body = d.text ? `<div style="margin-top:4px">${escHtml(clampText(d.text, 200))}</div>` : ''
        return title + body
      },
    },
    series: [
      {
        type: 'graph',
        layout: 'force',
        roam: true,
        cursor: 'pointer',
        force: { repulsion: 260, edgeLength: [50, 150], gravity: 0.08, layoutAnimation: animate },
        progressive: 400,
        categories: CATEGORY_ORDER.map(k => ({ name: KIND_LABEL[k] })),
        // Dragging follows the settle rather than standing apart from it: every
        // drag event restarts the iteration, and an unanimated settle runs all
        // ~483 steps inside the event.
        draggable: animate,
        data: graph.nodes.map((n) => {
          const color = kindColor(c, n.kind)
          return {
            id: n.id,
            name: n.name,
            category: CATEGORY_ORDER.indexOf(n.kind),
            symbolSize: n.size,
            ...nodeVisual(n, color, c.surface),
            label: {
              show: LABEL_ALWAYS.has(n.kind) || n.degree >= LABEL_DEGREE,
              position: 'right',
              distance: 5,
              color: n.kind === 'hub' || n.kind === 'persona' ? c.labelStrong : c.label,
              fontWeight: n.kind === 'hub' || n.kind === 'persona' ? 600 : 400,
              fontSize: 11,
            },
            detail: n.detail,
          }
        }),
        links: graph.links.map((l) => {
          const es = edgeStyle(l.weight)
          return {
            source: l.source,
            target: l.target,
            lineStyle: { width: es.width, opacity: es.opacity, color: c.edge, curveness: 0.18 },
          }
        }),
        labelLayout: { hideOverlap: true },
        emphasis: {
          focus: 'adjacency',
          label: { show: true },
          itemStyle: { shadowBlur: 12 },
          lineStyle: { opacity: 0.9 },
        },
        blur: { itemStyle: { opacity: 0.15 }, label: { show: false }, lineStyle: { opacity: 0.04 } },
        scaleLimit: { min: 0.4, max: 4 },
      },
    ],
  }
}

/** Brain map canvas + toolbar. Selection rides highlight/downplay actions;
 *  category filtering drives the (hidden) legend's select state; data
 *  updates merge so polls never restart the force layout. */
export function BrainGraph({ graph, selected, onSelect }: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<EChartsType | null>(null)

  /** The chart, or null while the panel is hidden. echarts builds a series'
   *  coordinate transforms from its container's size: touching a chart whose
   *  container is `display:none` (a keep-alive panel) leaves them null, and the
   *  next touch throws inside echarts' own matrix copy. Every mutation goes
   *  through here, and `shown` re-runs them when the panel comes back. */
  const liveChart = (): EChartsType | null => ((hostRef.current?.clientWidth ?? 0) > 0 ? chartRef.current : null)
  const selectRef = useRef(onSelect)
  selectRef.current = onSelect
  const colors = useGraphColors()
  // The force settle is motion the CSS media query cannot reach, so a reduced
  // motion request walks the whole simulation out inside the update instead of
  // ticking it frame by frame.
  const [animate] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  const [query, setQuery] = useState('')
  const [matchIdx, setMatchIdx] = useState(0)
  const [offKinds, setOffKinds] = useState<Set<NodeKind>>(() => new Set())
  /** False while a keep-alive wrapper hides the panel (display:none): the chart
   *  has no layout then, and echarts builds its coordinate transforms from it. */
  const [shown, setShown] = useState(false)

  const filterable = useMemo(() => CATEGORY_ORDER.filter(k => k !== 'hub'), [])
  const hasNodes = graph.nodes.length > 0

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return [] as GraphNode[]
    return graph.nodes.filter(
      n =>
        n.name.toLowerCase().includes(q) ||
        n.detail.title.toLowerCase().includes(q) ||
        n.detail.text.toLowerCase().includes(q),
    )
  }, [query, graph])

  const currentMatch = matches.length ? matches[matchIdx % matches.length] : null

  // Init once; rebuild the whole option only when the model or theme changes.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const chart = echarts.init(host)
    chartRef.current = chart
    chart.on('click', (p: { dataType?: string; data?: unknown }) => {
      const id = (p.data as { id?: unknown } | undefined)?.id
      if (p.dataType === 'node' && typeof id === 'string') selectRef.current(id)
      else if (!p.dataType) selectRef.current(null)
    })
    // Follow the container, wherever it comes from: window resize, sidebar
    // open/close, keep-alive redisplay. A 0-sized host (display:none panel)
    // is skipped — resizing to 0 blanks the canvas; the next non-zero
    // observation repaints it, and `shown` re-runs the option.
    const ro = new ResizeObserver(() => {
      const nextShown = host.clientWidth > 0 && host.clientHeight > 0
      setShown(nextShown)
      if (nextShown) chart.resize()
    })
    ro.observe(host)
    // First paint lands after layout — resize once the host has real size.
    const raf = requestAnimationFrame(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) chart.resize()
    })
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  // Data/theme changes MERGE: node ids are stable, so the force layout resumes
  // from its settled positions and the roam view stays where the user put it.
  // The chip filter is out of the deps — a press applies by action (instant, no
  // simulation restart) and the next rebuild reads the current set.
  useEffect(() => {
    const chart = liveChart()
    if (!chart) return
    chart.setOption(buildOption(graph, colors, animate, offKinds))
  }, [graph, colors, animate, shown])

  // Selection rides highlight/downplay actions — adjacency focus without a
  // force-layout restart.
  useEffect(() => {
    const chart = liveChart()
    if (!chart) return
    chart.dispatchAction({ type: 'downplay' })
    if (selected) {
      const dataIndex = graph.nodes.findIndex(n => n.id === selected)
      if (dataIndex >= 0) chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex })
    }
  }, [selected, graph, shown])

  const toggleKind = (k: NodeKind): void => {
    const next = new Set(offKinds)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    setOffKinds(next)
    liveChart()?.dispatchAction({ type: 'legendToggleSelect', name: KIND_LABEL[k] })
  }

  /** Zoom about the canvas centre through the same roam action the wheel
   *  drives: no local zoom bookkeeping, so button and wheel compose, and the
   *  series scaleLimit keeps both in range. */
  const zoomBy = (factor: number): void => {
    const chart = liveChart()
    const host = hostRef.current
    if (!chart || !host) return
    chart.dispatchAction({
      type: 'graphRoam',
      seriesIndex: 0,
      zoom: factor,
      originX: host.clientWidth / 2,
      originY: host.clientHeight / 2,
    })
  }

  /** Re-frame the map: zoom and centre are view options, so merging them
   *  leaves the settled layout (and the user's arrangement) untouched. */
  const resetView = (): void => {
    liveChart()?.setOption({ series: [{ zoom: 1, center: null }] })
  }

  /** Move the selection by one node, wrapping — the pointer-free path through
   *  the map. With nothing selected it starts at the top (or the bottom,
   *  walking backwards). */
  const step = (delta: number): void => {
    const nodes = graph.nodes
    if (!nodes.length) return
    const i = nodes.findIndex(n => n.id === selected)
    if (i < 0) {
      onSelect(nodes[delta > 0 ? 0 : nodes.length - 1].id)
      return
    }
    onSelect(nodes[(i + delta + nodes.length) % nodes.length].id)
  }

  const stepMatch = (): void => {
    if (!matches.length) return
    const next = (matchIdx + 1) % matches.length
    setMatchIdx(next)
    selectRef.current(matches[next].id)
  }

  const activeIndex = selected ? graph.nodes.findIndex(n => n.id === selected) : -1

  return (
    <div className={m('memory-graph-wrap')}>
      {hasNodes && (
        <div className={m('memory-graph-toolbar')}>
          <div className={m('memory-graph-chips')} role="group" aria-label="类别过滤">
            {filterable.map(k => (
              <button
                key={k}
                type="button"
                className={m(`memory-graph-chip${offKinds.has(k) ? ' is-off' : ''}`)}
                style={{ ['--chip-hue' as string]: kindColor(colors, k) }}
                onClick={() => { toggleKind(k) }}
                aria-pressed={!offKinds.has(k)}
              >
                <i aria-hidden />
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          <div className={m('memory-graph-search')}>
            <input
              type="search"
              value={query}
              placeholder="搜索节点…"
              aria-label="搜索节点"
              onChange={(e) => {
                setQuery(e.currentTarget.value)
                setMatchIdx(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  stepMatch()
                } else if (e.key === 'Escape') {
                  setQuery('')
                  setMatchIdx(0)
                }
              }}
            />
            {query.trim() !== '' && (
              <span className={m('memory-graph-search-count')}>
                {matches.length ? `${(matchIdx % matches.length) + 1}/${matches.length}` : '无匹配'}
              </span>
            )}
            {currentMatch && (
              <button type="button" className={m('memory-graph-search-jump')} onClick={stepMatch}>
                定位「{currentMatch.name}」
              </button>
            )}
          </div>
          <div className={m('memory-graph-zoom')} role="group" aria-label="缩放">
            <button type="button" aria-label="缩小" onClick={() => { zoomBy(1 / 1.25) }}>
              −
            </button>
            <button type="button" aria-label="重置视图" onClick={resetView}>
              ⌂
            </button>
            <button type="button" aria-label="放大" onClick={() => { zoomBy(1.25) }}>
              ＋
            </button>
          </div>
        </div>
      )}
      <div
        ref={hostRef}
        className={m('memory-graph-canvas')}
        role="listbox"
        tabIndex={0}
        aria-label={`记忆图谱：${graph.nodes.length} 个节点，${graph.links.length} 条关系。方向键浏览。`}
        aria-activedescendant={activeIndex >= 0 ? `memory-node-${activeIndex}` : undefined}
        onKeyDown={(e) => {
          const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
          const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          if (!forward && !back && e.key !== 'Escape') return
          e.preventDefault()
          if (e.key === 'Escape') onSelect(null)
          else step(forward ? 1 : -1)
        }}
      >
        {/* Addressed by the host's activedescendant: the canvas draws the map
            but cannot expose its nodes, so the same items are listed here as
            named options. */}
        <div className={m('memory-graph-nodes')} role="presentation">
          {graph.nodes.map((n, i) => (
            <div key={n.id} id={`memory-node-${i}`} role="option" aria-selected={n.id === selected}>
              {`${n.name} · ${KIND_LABEL[n.kind]}`}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
