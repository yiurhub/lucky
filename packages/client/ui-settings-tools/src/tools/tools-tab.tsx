import { errorMessage } from '@lucky/client-runtime/utils/error-text.js'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { EmptyState, AdaptiveGridSkeleton, TextInput } from '@lucky/ui-primitives'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { connectEvents } from '@lucky/client-runtime/core/api-client.js'
import { listTools, toggleTool } from '@lucky/client-runtime/apis/tools.js'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import css from '@lucky/ui-settings-tools/tools-panel.module.css'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
import { CARD_ROW_PX, ROW_STAGGER_MS, rowDelay } from '@lucky/ui-settings/tools/shared.js'

const m = makeScoped(css)

/** Action failures stay on a toast — a rejected toggle must not replace the
 *  whole list with an error page. */
function toastError(text: string): void {
  bus.emit('ui:toast', { text, durationMs: 4000 })
}

type ToolSource = 'builtin' | 'skill' | 'agent' | 'mcp' | 'live2d'
interface ToolEntry {
  name: string
  description: string
  enabled: boolean
  source: ToolSource
  mcpServer?: string
  /** A registration bridge honors the persisted switch; engine-registered
   *  tools without one are read-only rows. */
  toggleable?: boolean
}

/** Per-tool SVG glyph — mapped off the shared Icon registry. Fallback
 *  per source keeps unknown MCP/skill tools from rendering bare. */
function toolIconName(name: string, source: ToolSource): IconName {
  if (name === 'bash' || name === 'bash_output') return 'command'
  if (name === 'read') return 'file'
  if (name === 'write') return 'edit'
  if (name === 'find') return 'search'
  if (name === 'ask') return 'message-square'
  if (name === 'skill') return 'nav-skills'
  if (name === 'memory' || name.startsWith('memory_')) return 'database'
  if (name === 'play_motion') return 'play'
  if (name === 'live2d_expression') return 'sparkles'
  if (name === 'live2d_expression_stack_control') return 'palette'
  if (name === 'live2d_set_param') return 'settings'
  if (source === 'mcp') return 'database'
  if (source === 'skill') return 'nav-skills'
  return 'command'
}

// Render + toggle order. `skill` is included for completeness (the backend
// could in principle tag a tool skill-sourced). `agent` is the connected
// engine's native registry — the same read-only rows the skills page lists
// beside lucky's own store.
const GROUP_ORDER: readonly { key: ToolSource; label: string; note?: string }[] = [
  { key: 'builtin', label: 'BUILTIN' },
  { key: 'skill', label: 'SKILL' },
  { key: 'live2d', label: 'LIVE2D' },
  { key: 'agent', label: 'AGENT', note: '接入 agent 的原生工具 · 只读' },
  { key: 'mcp', label: 'MCP', note: 'MCP 工具随 server 生灭 · 在「MCP Servers」tab 管理' },
]

export function ToolsTab({ hidden }: { hidden?: boolean }): React.JSX.Element {
  const [data, setData] = useState<{ tools: ToolEntry[]; enabled: Record<string, boolean> } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // Tools currently flipping ON/OFF — drives the 220 ms animation.
  // Same Set pattern as the skills/MCP tabs; the tools tab has the
  // unique twist that the entire card is the toggle target, so
  // there's no separate pill to coordinate with.
  const [toggling, setToggling] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)

  useEffect(() => {
    void reload()
  }, [])
  // Remote toggle / MCP status change → patch or refetch the tools list. A
  // plain tool flip arrives with its new switch value, so it patches in place;
  // an MCP server change can add or drop tools, so it reloads (coalesced).
  useEffect(() => {
    let timer: number | undefined
    const reloadSoon = (): void => {
      if (timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        void reload()
      }, 120)
    }
    return connectEvents(
      (event, payload) => {
        if (event === 'tool.enabled-changed') {
          const { name, enabled } = (payload ?? {}) as { name?: unknown; enabled?: unknown }
          if (typeof name !== 'string' || typeof enabled !== 'boolean') return
          setData(prev =>
            prev
              ? {
                ...prev,
                enabled: { ...prev.enabled, [name]: enabled },
                tools: prev.tools.map(t => (t.name === name ? { ...t, enabled } : t)),
              }
              : prev,
          )
          return
        }
        if (event === 'mcp.enabled-changed' || event === 'mcp.status-changed') reloadSoon()
      },
      () => {},
    )
  }, [])
  async function reload(): Promise<void> {
    try {
      const env = await listTools()
      setData({ tools: Array.isArray(env.tools) ? env.tools : [], enabled: env.enabled })
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? errorMessage(e) : String(e))
    }
  }
  async function toggle(name: string, enabled: boolean): Promise<void> {
    setToggling(prev => new Set(prev).add(name))
    // Optimistic — flip the enabled map immediately so the card
    // animates without waiting for the POST round-trip. The bus
    // event refetch is the source of truth for any drift.
    setData(prev =>
      prev
        ? {
          ...prev,
          enabled: { ...prev.enabled, [name]: enabled },
          tools: prev.tools.map(t => (t.name === name ? { ...t, enabled } : t)),
        }
        : prev,
    )
    try {
      await toggleTool(name, enabled)
    } catch (e) {
      setData(prev =>
        prev
          ? {
            ...prev,
            enabled: { ...prev.enabled, [name]: !enabled },
            tools: prev.tools.map(t => (t.name === name ? { ...t, enabled: !enabled } : t)),
          }
          : prev,
      )
      toastError(`切换失败：${e instanceof Error ? errorMessage(e) : String(e)}`)
    } finally {
      window.setTimeout(() => {
        setToggling((prev) => {
          const next = new Set(prev)
          next.delete(name)
          return next
        })
      }, 220)
    }
  }

  // Every tool in the list is backend-registered (builtin / live2d / mcp);
  // the Live2D stage tools come from the same dsh registry as the rest.
  const merged: ToolEntry[] = useMemo(() => data?.tools ?? [], [data])
  const filteredTools = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    return q === '' ? merged : merged.filter(t => `${t.name} ${t.description} ${t.source}`.toLowerCase().includes(q))
  }, [merged, deferredFilter])

  const groups = GROUP_ORDER.map(g => ({ ...g, items: filteredTools.filter(t => t.source === g.key) })).filter(
    g => g.items.length > 0,
  )

  return (
    // No wrapping Card — grouped flat page: one zone-head + hit-list per source.
    // Same shell as the other list tabs: the header keeps its row and the
    // grouped body scrolls under it, so the panel's tab strip stays put.
    <section className="panel-page panel-page--list" hidden={hidden}>
      <header className="panel-page-head">
        <div className="panel-page-title">
          <h3>Tools</h3>
          <span className="panel-page-sub">LLM function-calling · 按来源分组 · 有注册桥接的工具可开关</span>
        </div>
        <div className="panel-page-actions">
          <TextInput
            className={m('skills-filter')}
            size="sm"
            clearable
            value={filter}
            onValueChange={setFilter}
            placeholder="筛选 tool…"
          />
        </div>
      </header>

      <div className="skills-installed">
        {loadError ? (
          <EmptyState
            variant="error"
            title="加载失败"
            hint={loadError}
            action={{ label: '重试', onClick: () => void reload() }}
          />
        ) : data === null ? (
          <AdaptiveGridSkeleton
            variant="row"
            rowHeight={CARD_ROW_PX}
            staggerMs={ROW_STAGGER_MS}
            min={3}
            onSkip={() => { setData({ tools: [], enabled: {} }) }}
            skipHint="点击跳过加载"
          />
        ) : merged.length === 0 ? (
          <EmptyState variant="empty" title="没有任何 tool" />
        ) : groups.length === 0 ? (
          <EmptyState variant="empty" title="没有匹配的 tool" hint="清空筛选或换一个关键词" />
        ) : (
          groups.map(g => (
            <div className={m('skills-group')} key={g.key}>
              <div className="skills-zone-head">
                <span className="skills-zone-eyebrow">{g.label}</span>
                <span className="skills-zone-meta">{g.items.length} 个</span>
              </div>
              <div className="hit-list">
                {g.items.map((t, i) => (
                  <ToolCard
                    key={`${g.key}:${t.name}`}
                    tool={t}
                    readonly={g.key === 'mcp' || t.toggleable === false}
                    onToggle={() => {
                      void toggle(t.name, !t.enabled)
                    }}
                    toggling={toggling.has(t.name)}
                    delay={i}
                  />
                ))}
              </div>
              {g.note ? <p className={m('skills-group-note')}>{g.note}</p> : null}
            </div>
          ))
        )}
      </div>
    </section>
  )
}

function ToolCard({
  tool,
  readonly,
  onToggle,
  toggling,
  delay,
}: {
  tool: ToolEntry
  readonly: boolean
  onToggle: () => void
  toggling: boolean
  delay: number
}): React.JSX.Element {
  // Same plugin-market row as the other lists: glyph tile | name +
  // provenance byline / clamped description | source + status on the
  // right rail. The whole card stays the toggle target for non-MCP
  // tools; MCP tools are read-only rows (they follow their server).
  return (
    <div
      role={readonly ? undefined : 'button'}
      tabIndex={readonly ? undefined : 0}
      className={`hit-card${readonly ? '' : ' is-clickable'}${tool.enabled ? '' : ' is-off'}${toggling ? ' is-toggling' : ''}`}
      style={{ '--row-delay': rowDelay(delay) } as React.CSSProperties}
      onClick={readonly ? undefined : onToggle}
      onKeyDown={
        readonly
          ? undefined
          : (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onToggle()
            }
          }
      }
      aria-label={readonly ? tool.name : `${tool.enabled ? '关闭' : '开启'} ${tool.name}`}
    >
      <span className="hit-card-icon" aria-hidden>
        <Icon name={toolIconName(tool.name, tool.source)} size={20} />
      </span>
      <div className="hit-card-info">
        <div className="hit-card-name-line">
          <span className="hit-card-name">{tool.name}</span>
          {/* Provenance: which MCP server injects this tool. */}
          <span className="hit-card-byline">
            {tool.source === 'mcp' && tool.mcpServer ? `↳ ${tool.mcpServer}` : tool.source}
          </span>
        </div>
        <div className="hit-card-desc">{tool.description || '（无描述）'}</div>
      </div>
      <div className="hit-card-actions">
        <span className="hit-card-source">{tool.source}</span>
        {tool.enabled ? (
          <span className="hit-card-installed hit-card-status">
            <Icon name="check" size={13} /> 启用
          </span>
        ) : (
          <span className="hit-card-source hit-card-status">已关闭</span>
        )}
      </div>
    </div>
  )
}
