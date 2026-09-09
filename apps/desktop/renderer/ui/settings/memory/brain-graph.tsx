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
import { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { GraphChart } from 'echarts/charts';
import { LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsType } from 'echarts/core';
import { hexToRgba } from '../usage/shared';
import css from '../memory-panel.module.css';
import { makeScoped } from '../scoped';
import { KIND_LABEL, type GraphNode, type MemoryGraph, type NodeKind } from './graph';

const m = makeScoped(css);

echarts.use([GraphChart, LegendComponent, TooltipComponent, CanvasRenderer]);

interface Props {
  graph: MemoryGraph;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

interface GraphColors {
  hub: string;
  memory: string;
  user: string;
  doc: string;
  fact: string;
  persona: string;
  label: string;
  labelStrong: string;
  edge: string;
  surface: string;
}

const kindColor = (c: GraphColors, k: NodeKind): string => c[k];

/** Theme colours read once per mount, alpha-tinted from the token hexes. */
function useGraphColors(): GraphColors {
  return useMemo(() => {
    const s = getComputedStyle(document.documentElement);
    // hexToRgba only parses #rrggbb — non-hex token values fall back.
    const v = (name: string, fb: string): string => {
      const raw = s.getPropertyValue(name).trim();
      return /^#?[0-9a-fA-F]{6}$/.test(raw) ? `#${raw.replace('#', '')}` : fb;
    };
    return {
      hub: v('--dsw-static-neutral-500', '#98989d'),
      memory: v('--dsw-alias-state-business-primary', '#2f6bff'),
      user: v('--dsw-static-blue-500', '#0a84ff'),
      doc: v('--dsw-static-deepseek-500', '#4d6bfe'),
      fact: v('--dsw-static-green-500', '#30d158'),
      persona: v('--dsw-static-amber-500', '#ff9f0a'),
      label: v('--dsw-alias-label-tertiary', '#86868b'),
      labelStrong: v('--dsw-alias-label-primary', '#1d1d1f'),
      edge: v('--dsw-alias-border-l2', 'rgba(0,0,0,0.10)'),
      surface: v('--dsw-static-neutral-00', '#ffffff'),
    };
  }, []);
}

const CATEGORY_ORDER: NodeKind[] = ['hub', 'memory', 'user', 'doc', 'fact', 'persona'];
/** Leaf labels yield to hover; anchors and busy nodes keep theirs. */
const LABEL_ALWAYS = new Set<NodeKind>(['hub', 'persona']);
const LABEL_DEGREE = 4;

/** Edge weight → width/opacity tiers (1 shared token … many). */
function edgeStyle(weight: number): { width: number; opacity: number } {
  if (weight >= 4) return { width: 2.4, opacity: 0.5 };
  if (weight >= 2) return { width: 1.6, opacity: 0.35 };
  return { width: 1, opacity: 0.22 };
}

/** Tooltip formatter renders HTML — node titles/bodies are raw content, so
 *  they escape before interpolation; long bodies clamp to keep the card
 *  inside the canvas even on unbroken CJK/URL runs. */
const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clampText = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Anchor nodes get a gradient core + glow ring; content nodes a flat core. */
function nodeVisual(n: GraphNode, color: string, surface: string): Record<string, unknown> {
  const anchor = n.kind === 'hub' || n.kind === 'persona';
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
    };
  }
  return {
    itemStyle: { color, borderColor: surface, borderWidth: 1.2, shadowBlur: 4, shadowColor: hexToRgba(color, 0.25) },
  };
}

function buildOption(graph: MemoryGraph, c: GraphColors): echarts.EChartsCoreOption {
  return {
    legend: {
      show: false, // category visibility is driven by the HTML chips below
      data: CATEGORY_ORDER.map((k) => KIND_LABEL[k]),
    },
    tooltip: {
      confine: true,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.edge,
      textStyle: { color: c.label, fontSize: 12 },
      extraCssText:
        'max-width: 280px; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; border-radius: 8px; box-shadow: 0 6px 20px rgba(0,0,0,0.18);',
      formatter: (p: { dataType?: string; data?: { detail?: { title?: string; text?: string } } }) => {
        const d = p.data?.detail;
        if (!d) return '';
        const title = `<div style="font-weight:600;color:${c.labelStrong}">${escHtml(clampText(d.title ?? '', 64))}</div>`;
        const body = d.text ? `<div style="margin-top:4px">${escHtml(clampText(d.text, 200))}</div>` : '';
        return title + body;
      },
    },
    series: [
      {
        type: 'graph',
        layout: 'force',
        roam: true,
        draggable: true,
        zoom: 1,
        force: { repulsion: 260, edgeLength: [50, 150], gravity: 0.08, layoutAnimation: true },
        progressive: 400,
        categories: CATEGORY_ORDER.map((k) => ({ name: KIND_LABEL[k] })),
        data: graph.nodes.map((n) => {
          const color = kindColor(c, n.kind);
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
          };
        }),
        links: graph.links.map((l) => {
          const es = edgeStyle(l.weight);
          return {
            source: l.source,
            target: l.target,
            lineStyle: { width: es.width, opacity: es.opacity, color: c.edge, curveness: 0.18 },
          };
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
  };
}

/** Brain map canvas + toolbar. Selection rides highlight/downplay actions;
 *  category filtering drives the (hidden) legend's select state; data
 *  updates merge so polls never restart the force layout. */
export function BrainGraph({ graph, selected, onSelect }: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const graphRef = useRef(graph);
  const zoomRef = useRef(1);
  graphRef.current = graph;
  const colors = useGraphColors();

  const [query, setQuery] = useState('');
  const [matchIdx, setMatchIdx] = useState(0);
  const [offKinds, setOffKinds] = useState<Set<NodeKind>>(() => new Set());

  const filterable = useMemo(() => CATEGORY_ORDER.filter((k) => k !== 'hub'), []);
  const hasNodes = graph.nodes.length > 0;

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [] as GraphNode[];
    return graph.nodes.filter(
      (n) =>
        n.name.toLowerCase().includes(q) ||
        n.detail.title.toLowerCase().includes(q) ||
        n.detail.text.toLowerCase().includes(q)
    );
  }, [query, graph]);

  const currentMatch = matches.length ? matches[matchIdx % matches.length] : null;

  // Init once; rebuild the whole option only when the model or theme changes.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = echarts.init(host);
    chartRef.current = chart;
    chart.on('click', (p: { dataType?: string; data?: unknown }) => {
      const id = (p.data as { id?: unknown } | undefined)?.id;
      if (p.dataType === 'node' && typeof id === 'string') selectRef.current(id);
      else if (!p.dataType) selectRef.current(null);
    });
    // Follow the container, wherever it comes from: window resize, sidebar
    // open/close, keep-alive redisplay. A 0-sized host (display:none panel)
    // is skipped — resizing to 0 blanks the canvas; the next non-zero
    // observation repaints it.
    const ro = new ResizeObserver(() => {
      if (host.clientWidth === 0 || host.clientHeight === 0) return;
      chart.resize();
    });
    ro.observe(host);
    // First paint lands after layout — resize once the host has real size.
    const raf = requestAnimationFrame(() => {
      if (host.clientWidth > 0 && host.clientHeight > 0) chart.resize();
    });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // Data/theme changes: the first paint builds from scratch, later ones
  // MERGE (nodes carry stable ids) so polls keep the settled force layout.
  const firstPaintRef = useRef(true);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(buildOption(graph, colors), { notMerge: firstPaintRef.current });
    firstPaintRef.current = false;
    // The rebuilt option carries zoom: 1 — keep the ± tracker in step.
    zoomRef.current = 1;
    // A rebuild resets the legend's select map — re-apply the chip filter.
    for (const k of offKinds) chart.dispatchAction({ type: 'legendToggleSelect', name: KIND_LABEL[k as NodeKind] });
  }, [graph, colors]); // offKinds intentionally excluded — applied via the toggle handler

  // Selection rides highlight/downplay actions — adjacency focus without a
  // force-layout restart.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.dispatchAction({ type: 'downplay' });
    if (selected) {
      const dataIndex = graph.nodes.findIndex((n) => n.id === selected);
      if (dataIndex >= 0) chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex });
    }
  }, [selected, graph]);

  const toggleKind = (k: NodeKind): void => {
    const chart = chartRef.current;
    const next = new Set(offKinds);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setOffKinds(next);
    chart?.dispatchAction({ type: 'legendToggleSelect', name: KIND_LABEL[k] });
  };

  // Zoom tracked in a ref — getOption() deep-clones the whole option model,
  // far too heavy for a ± button.
  const setZoom = (factor: number): void => {
    const chart = chartRef.current;
    if (!chart) return;
    const next = Math.min(4, Math.max(0.4, zoomRef.current * factor));
    zoomRef.current = next;
    chart.setOption({ series: [{ zoom: next }] });
  };

  // Fit = rebuild from scratch: re-runs the force layout at zoom 1 and
  // resets pan; chip filter and the active selection are re-applied.
  const fit = (): void => {
    const chart = chartRef.current;
    if (!chart) return;
    zoomRef.current = 1;
    chart.setOption(buildOption(graphRef.current, colors), { notMerge: true });
    for (const k of offKinds) chart.dispatchAction({ type: 'legendToggleSelect', name: KIND_LABEL[k] });
    if (selectedRef.current) {
      const dataIndex = graphRef.current.nodes.findIndex((n) => n.id === selectedRef.current);
      if (dataIndex >= 0) chart.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex });
    }
  };

  const stepMatch = (): void => {
    if (!matches.length) return;
    const next = (matchIdx + 1) % matches.length;
    setMatchIdx(next);
    selectRef.current(matches[next].id);
  };

  return (
    <div className={m('memory-graph-wrap')}>
      {hasNodes && (
        <div className={m('memory-graph-toolbar')}>
          <div className={m('memory-graph-chips')} role="group" aria-label="类别过滤">
            {filterable.map((k) => (
              <button
                key={k}
                type="button"
                className={m(`memory-graph-chip${offKinds.has(k) ? ' is-off' : ''}`)}
                style={{ ['--chip-hue' as string]: kindColor(colors, k) }}
                onClick={() => toggleKind(k)}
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
                setQuery(e.currentTarget.value);
                setMatchIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  stepMatch();
                } else if (e.key === 'Escape') {
                  setQuery('');
                  setMatchIdx(0);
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
            <button type="button" aria-label="缩小" onClick={() => setZoom(1 / 1.25)}>
              −
            </button>
            <button type="button" aria-label="重置视图" onClick={fit}>
              ⌂
            </button>
            <button type="button" aria-label="放大" onClick={() => setZoom(1.25)}>
              ＋
            </button>
          </div>
        </div>
      )}
      <div ref={hostRef} className={m('memory-graph-canvas')} />
    </div>
  );
}
