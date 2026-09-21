// Single session card — the row in the Sessions list. Frosted-glass
// surface, 3-column grid: id+persona+model header / role mini bars /
// usage ring + actions. Actions (切换 + 删除) live in the trailing
// column so the eye finds them at the right edge; nested buttons are
// avoided by making the whole card a `role="button"` div and stopping
// click propagation on the inner action group.

import type { KeyboardEvent } from 'react'
import type { SessionStats } from '@lucky/contracts/types.js'
import { Badge, Button, Dropdown } from '@lucky/ui-primitives'
import { Icon } from '@lucky/ui-primitives'
import css from '../sessions-panel.module.css'
import { makeScoped } from '../scoped'
import type { Session } from './shared'
import { fmtTimeShort } from './shared'
import { KindBars, UsageRing } from './charts'
import { contextOccupancy } from './context-occupancy'

const sc = makeScoped(css)

interface Props {
  session: Session
  stats: SessionStats | null
  /** Persona choices for this session's picker — id + display name. */
  personas: { id: string; name: string }[]
  /** Model choices from dsh's own catalog; '' = follow the global default. */
  modelItems: { value: string; label: string; sub?: string }[]
  onOpen: () => void
  onBind: () => void
  /** Rebind this session's persona (per-session; the active session is
   *  unaffected — `onBind` below is what switches the active session). */
  onBindPersona: (personaId: string) => void
  /** Rebind this session's model — dsh's own selection, so its picker and the
   *  next request follow. */
  onBindModel: (modelId: string) => void
  onRemove: () => void
  /** dsh's global default (`ctx.agentDefaultModel`) as `provider/model`, empty
   *  when none is set. A session with no selection of its own resolves this per
   *  request — dsh binds nothing at create — so the control says as much
   *  instead of leaving an empty value that reads as unbound. */
  defaultModel?: string
}

export function SessionCard({
  session: s,
  stats,
  personas,
  modelItems,
  onOpen,
  onBind,
  onBindPersona,
  onBindModel,
  onRemove,
  defaultModel,
}: Props): React.JSX.Element {
  // Ring fill = dsh's context occupancy — its token-meter pressure run through
  // dsh's own `contextOccupancy`, not a lucky-side fold.
  const occupancy = contextOccupancy(s.contextPressure ?? undefined)
  function handleKey(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div
      role="button"
      tabIndex={0}
      className={sc(`session-card${s.active ? ' is-active' : ''}`)}
      onClick={onOpen}
      onKeyDown={handleKey}
      aria-label={`打开 session ${s.id}`}
    >
      {s.active ? (
        <div className={sc('session-card-ribbon')} aria-label="当前活跃会话">
          IN USE
        </div>
      ) : null}
      <div className={sc('session-card-id')}>
        <span className={sc('session-card-dot')} aria-hidden />
        <div className={sc('session-card-id-block')}>
          <div className={sc('session-card-id-row')}>
            <strong>{s.id}</strong>
            {!s.active ? <Badge variant="neutral">idle</Badge> : null}
          </div>
          <div className={sc('session-card-sub')}>
            {/* Per-session persona binding. The picker writes THIS session's
                row in config.json's personas map. */}
            <span className={sc('session-card-persona')} onClick={(e) => { e.stopPropagation() }}>
              <Dropdown
                compact
                value={s.boundPersona ?? s.persona}
                onChange={onBindPersona}
                items={personas.map(p => ({ value: p.id, label: p.name, sub: p.id }))}
              />
            </span>
            <span className={sc('session-card-sub-sep')}>·</span>
            {/* Per-session model: the same selection dsh's own picker reads
                and writes, offered from dsh's catalog — one state, both UIs. */}
            <span className={sc('session-card-model')} onClick={(e) => { e.stopPropagation() }}>
              <Dropdown
                compact
                searchable
                value={s.model}
                onChange={onBindModel}
                items={modelItems}
                placeholder={defaultModel ? `跟随全局 · ${defaultModel}` : '跟随全局默认'}
              />
            </span>
          </div>
        </div>
      </div>

      <KindBars stats={stats} />

      <div className={sc('session-card-foot')}>
        <UsageRing occupancy={occupancy} />
        <span className={sc('session-card-time')}>{fmtTimeShort(s.updatedAt)}</span>
      </div>

      {/* Trailing action column — buttons live at the very right edge so
          切换 (primary) and 删除 (ghost) sit together, visually anchored.
          Click events are stopped so a button click doesn't also fire
          the card's open-detail behaviour. */}
      <div className={sc('session-card-actions')} onClick={(e) => { e.stopPropagation() }}>
        {!s.active && (
          <Button
            variant="primary"
            iconOnly
            aria-label="切换"
            title="切换"
            className={sc('session-card-switch')}
            onClick={onBind}
          >
            <Icon name="arrow-up-right" size={14} />
          </Button>
        )}
        <Button
          variant="ghost"
          iconOnly
          aria-label="删除"
          title="删除"
          className="list-del"
          onClick={onRemove}
        >
          <Icon name="trash" size={14} />
        </Button>
      </div>
    </div>
  )
}
