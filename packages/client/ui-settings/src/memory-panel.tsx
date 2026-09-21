// Memory graph panel — the dsh-side curated notes layer (the memory domain),
// knowledge (lucky_knowledge) and personas as one force-directed map. The
// backend serves raw material only (entries + char budgets + knowledge +
// persona cards); nodes/edges are derived here (see memory/graph.ts). The
// page is read-only — edits stay on the memory tool's existing flow.
import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getApiBaseUrl } from '@lucky/client-runtime/apis/base.js'
import { useStores } from '@lucky/client-runtime/stores/index.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { Skeleton } from '@lucky/ui-primitives'
import { buildGraph, KIND_LABEL, type GraphNodeDetail, type MemoryGraphPayload } from './memory/graph'
import { BrainGraph } from './memory/brain-graph'
import css from './memory-panel.module.css'
import { makeScoped } from './scoped'

const m = makeScoped(css)

async function fetchGraph(sid: string): Promise<MemoryGraphPayload> {
  // The one resolver — it answers `location.origin` for a browser and the
  // host's own address for the shell, and it never rejects. A literal
  // `127.0.0.1:14521` here would be a second answer, wrong the moment the
  // backend is pointed anywhere else.
  const base = await getApiBaseUrl()
  const res = await fetch(`${base}/api/v1/memory/graph?session=${encodeURIComponent(sid)}`)
  if (!res.ok) throw new Error(`memory/graph ${res.status}`)
  return (await res.json()) as MemoryGraphPayload
}

const KIND_CLASS: Record<string, string> = {
  hub: 'is-hub',
  memory: 'is-memory',
  user: 'is-user',
  doc: 'is-doc',
  fact: 'is-fact',
  persona: 'is-persona',
}

/** Sidebar badge glyph per node kind — the hub-and-spoke mark for cluster
 *  anchors, chat bubbles for saved notes, the person for portraits. */
const KIND_ICON: Record<string, IconName> = {
  hub: 'nav-gateway',
  memory: 'message-square',
  user: 'nav-personas',
  doc: 'file',
  fact: 'tag',
  persona: 'persona',
}

/** Cluster overview tiles — counts straight off the payload, plus the two
 *  real char budgets (MEMORY/USER) as usage meters. No invented series. */
function MemoryKpis({ payload }: { payload: MemoryGraphPayload }): React.JSX.Element {
  const pct = (used: number, limit: number): number => Math.min(100, Math.round((used / Math.max(1, limit)) * 100))
  const tiles: Array<{ label: string; value: number; unit: string; meter?: { used: number; limit: number } }> = [
    {
      label: '记忆 MEMORY',
      value: payload.memory.entries.length,
      unit: '条',
      meter: { used: payload.memory.charCount, limit: payload.memory.charLimit },
    },
    {
      label: '画像 USER',
      value: payload.user.entries.length,
      unit: '条',
      meter: { used: payload.user.charCount, limit: payload.user.charLimit },
    },
    { label: '知识文档', value: payload.knowledge.docs.length, unit: '篇' },
    { label: '知识要点', value: payload.knowledge.facts.length, unit: '组' },
  ]
  return (
    <div className={m('memory-kpis')}>
      {tiles.map(t => (
        <div key={t.label} className={m('memory-kpi')}>
          <span className={m('memory-kpi-label')}>{t.label}</span>
          <span className={m('memory-kpi-value')}>
            {t.value}
            <small>{t.unit}</small>
          </span>
          {t.meter && (
            <div className={m('memory-meter')}>
              <div className={m('memory-meter-track')}>
                <div className={m('memory-meter-fill')} style={{ width: `${pct(t.meter.used, t.meter.limit)}%` }} />
              </div>
              <span className={m('memory-meter-label')}>
                {t.meter.used}/{t.meter.limit} 字符
              </span>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

function DetailSidebar({ detail, onClose }: { detail: GraphNodeDetail; onClose: () => void }): React.JSX.Element {
  return (
    <aside className={m('memory-side')}>
      <div className={m('memory-side-head')}>
        <span className={m(`memory-side-badge ${KIND_CLASS[detail.kind] ?? ''}`)}>
          <i className={m('memory-side-badge-dot')} aria-hidden />
          <Icon name={KIND_ICON[detail.kind] ?? 'info'} size={11} />
          {KIND_LABEL[detail.kind]}
        </span>
        <button type="button" className="ui-modal-close" onClick={onClose} aria-label="关闭详情">
          <Icon name="close" size={14} />
        </button>
      </div>
      <h3 className={m('memory-side-title')}>{detail.title}</h3>
      {detail.meta && <p className={m('memory-side-meta')}>{detail.meta}</p>}
      {detail.traits && detail.traits.length > 0 && (
        <div className={m('memory-traits')}>
          {detail.traits.map(t => (
            <span key={t} className={m('memory-trait')}>
              {t}
            </span>
          ))}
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
            {detail.charCount}/{detail.charLimit} 字符
          </span>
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

export function MemoryPanel(): React.JSX.Element {
  const [selected, setSelected] = useState<string | null>(null)
  // The agent's notes are per session; the panel follows the active one.
  const { ui } = useStores()
  const [uiState] = ui
  const sid = uiState.settings?.sessionId || 'main'
  const { data, error } = useQuery({
    queryKey: ['memory', 'graph', sid],
    queryFn: () => fetchGraph(sid),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })

  // Poll stabilizer: react-query hands back a fresh object every refetch even
  // when nothing changed; the last payload is only swapped when the serialized
  // content differs, so graph derivation + the chart's option never rebuild
  // on a no-op poll.
  const lastKeyRef = useRef('')
  const lastPayloadRef = useRef<MemoryGraphPayload | null>(null)
  const payload = useMemo(() => {
    const key = data ? JSON.stringify(data) : ''
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key
      lastPayloadRef.current = data ?? null
    }
    return lastPayloadRef.current
  }, [data])
  const graph = useMemo(() => (payload ? buildGraph(payload) : null), [payload])
  const selectedNode = graph?.nodes.find(n => n.id === selected) ?? null

  const loadError = error instanceof Error ? error.message : null
  const memoryEmpty = !payload?.memory.entries.length && !payload?.user.entries.length
  const allEmpty =
    memoryEmpty && !payload?.knowledge.docs.length && !payload?.knowledge.facts.length && !payload?.personas.length

  return (
    <section className={m('memory-panel')}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>记忆图谱</h3>
          <span className="panel-page-sub">
            会话 <code>{payload?.sessionId ?? sid}</code> · memory 按会话隔离，user 全局共用，knowledge 随会话绑定的角色
          </span>
        </div>
      </header>

      {!payload && !loadError ? <MemoryLoading /> : null}

      {loadError && (
        <div className={m('memory-note')} role="alert">
          后端连接失败（{loadError}）— 请确认 lucky 服务已启动。
        </div>
      )}
      {payload && !payload.available && (
        <div className={m('memory-note')}>dsh 引擎尚未就绪 — 记忆数据在引擎启动后自动加载。</div>
      )}
      {payload && payload.available && memoryEmpty && (
        <div className={m('memory-note')}>
          暂无记忆条目 — 助手在对话中通过 memory 工具保存的长期笔记（MEMORY / USER）会出现在这里。
        </div>
      )}

      {payload && graph && !allEmpty && (
        <>
          <MemoryKpis payload={payload} />
          <div className={m('memory-body')}>
            <div className={m('memory-graph-card')}>
              <div className={m('memory-graph-plot')}>
                <BrainGraph graph={graph} selected={selected} onSelect={setSelected} />
              </div>
            </div>
            {selectedNode ? (
              <DetailSidebar detail={selectedNode.detail} onClose={() => { setSelected(null) }} />
            ) : (
              <SidePlaceholder />
            )}
          </div>
        </>
      )}

      {payload && graph && allEmpty && (
        <div className={m('memory-empty')}>
          <p className={m('memory-empty-title')}>暂无记忆数据</p>
          <p className={m('memory-empty-sub')}>记忆条目、知识与角色数据都会汇聚成这张关系图。</p>
        </div>
      )}
    </section>
  )
}

/** Graph-row placeholder — the same KPI strip and graph card the loaded
 *  panel uses, so the page fills the viewport from the first paint instead
 *  of showing a header over empty space. `.memory-body`'s `flex: 1` is what
 *  makes it absorb the leftover height, exactly like the real row. */
function MemoryLoading(): React.JSX.Element {
  return (
    <>
      <div className={m('memory-kpis')} role="status" aria-label="加载记忆图谱">
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className={m('memory-kpi')}>
            <Skeleton height={10} width="46%" delay={i * 40} />
            <Skeleton height={20} width="64%" delay={i * 40 + 30} />
          </div>
        ))}
      </div>
      <div className={m('memory-body')} aria-hidden>
        <div className={m('memory-graph-card')}>
          <div className={m('memory-graph-plot')}>
            <Skeleton style={{ width: '100%', height: '100%' }} delay={80} />
          </div>
        </div>
        <SidePlaceholder />
      </div>
    </>
  )
}

/** Hint + legend column shown until a node is picked. */
function SidePlaceholder(): React.JSX.Element {
  return (
    <aside className={m('memory-side is-placeholder')}>
      <p className={m('memory-side-hint')}>点击节点，或用方向键浏览后查看全文；滚动缩放，拖拽整理布局。</p>
      <ul className={m('memory-side-legend')}>
        {(['memory', 'user', 'doc', 'fact', 'persona'] as const).map(k => (
          <li key={k}>
            <i className={m(`memory-side-dot ${KIND_CLASS[k]}`)} />
            {KIND_LABEL[k]}
          </li>
        ))}
      </ul>
    </aside>
  )
}
