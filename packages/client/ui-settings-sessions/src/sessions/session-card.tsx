// Single session card — the row in the Sessions list. Frosted-glass
// surface, 3-column grid: id+persona+model header / role mini bars /
// usage ring + actions. The trailing column keeps the delete affordance;
// double-clicking an inactive card switches the active session to it.

import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import type { SessionStats } from '@lucky/contracts/types.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { Button, Dropdown, Icon } from '@lucky/ui-primitives'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from '@lucky/ui-settings-sessions/sessions-panel.module.css'
import { NS } from '@lucky/ui-settings-sessions/locales.js'
import { makeScoped } from '@lucky/ui-settings/scoped.js'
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
  /** True while this session's delete request is in flight. */
  deleting?: boolean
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
  deleting = false,
  defaultModel,
}: Props): React.JSX.Element {
  const t = useT(NS)
  // Ring fill = dsh's context occupancy — its token-meter pressure run through
  // dsh's own `contextOccupancy`, not a lucky-side fold.
  const occupancy = contextOccupancy(s.contextPressure ?? undefined)
  // An inactive card's single click waits out the double-click window so the
  // first click of a double-click does not open the session before switching.
  const openTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => {
    if (openTimer.current !== undefined) window.clearTimeout(openTimer.current)
  }, [])
  function handleClick(): void {
    if (s.active) {
      onOpen()
      return
    }
    if (openTimer.current !== undefined) window.clearTimeout(openTimer.current)
    openTimer.current = window.setTimeout(() => {
      openTimer.current = undefined
      onOpen()
    }, 220)
  }
  function handleDoubleClick(e: MouseEvent<HTMLDivElement>): void {
    if (e.target !== e.currentTarget && (e.target as HTMLElement).closest('[data-card-control]')) return
    if (s.active) return
    if (openTimer.current !== undefined) {
      window.clearTimeout(openTimer.current)
      openTimer.current = undefined
    }
    onBind()
  }
  function handleKey(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div
      role="button"
      tabIndex={0}
      className={sc(`session-card${s.active ? ' is-active' : ''}${deleting ? ' is-deleting' : ''}`)}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKey}
      aria-label={t('card.openAria', { id: s.id })}
      aria-busy={deleting || undefined}
      title={s.active ? undefined : t('card.doubleClickHint')}
    >
      <div className={sc('session-card-id')}>
        <span className={sc('session-card-dot')} aria-hidden />
        <div className={sc('session-card-id-block')}>
          <div className={sc('session-card-id-row')}>
            <strong>{s.id}</strong>
            {!s.active ? <Tag tone="neutral">{t('card.idle')}</Tag> : null}
          </div>
          <div className={sc('session-card-sub')}>
            {/* Per-session persona binding. The picker writes THIS session's
                row in config.json's personas map. */}
            <span
              className={sc('session-card-persona')}
              data-card-control
              onClick={(e) => { e.stopPropagation() }}
            >
              <Dropdown
                size="sm"
                value={s.boundPersona ?? s.persona}
                onValueChange={onBindPersona}
                items={personas.map(p => ({ value: p.id, label: p.name, sub: p.id }))}
              />
            </span>
            <span className={sc('session-card-sub-sep')}>·</span>
            {/* Per-session model: the same selection dsh's own picker reads
                and writes, offered from dsh's catalog — one state, both UIs. */}
            <span
              className={sc('session-card-model')}
              data-card-control
              onClick={(e) => { e.stopPropagation() }}
            >
              <Dropdown
                size="sm"
                searchable
                value={s.model}
                onValueChange={onBindModel}
                items={modelItems}
                placeholder={defaultModel ? t('model.followGlobalWith', { model: defaultModel }) : t('model.followGlobal')}
              />
            </span>
          </div>
        </div>
      </div>

      <KindBars stats={stats} />

      <div className={sc('session-card-foot')}>
        <UsageRing occupancy={occupancy} loading={stats === null} />
        <span className={sc('session-card-time')}>{fmtTimeShort(s.updatedAt)}</span>
      </div>

      {/* Trailing action column — the delete affordance stays at the right
          edge; switching is double-click on the card. Click events are stopped
          so a button click doesn't also fire the card's open-detail behaviour. */}
      <div
        className={sc('session-card-actions')}
        data-card-control
        onClick={(e) => { e.stopPropagation() }}
      >
        <Button
          variant="ghost"
          iconOnly
          aria-label={deleting ? t('card.deletingAria') : t('card.delete')}
          title={deleting ? t('card.deletingTitle') : t('card.delete')}
          className="list-del"
          disabled={deleting}
          loading={deleting}
          onClick={onRemove}
        >
          {deleting ? null : <Icon name="trash" size={14} />}
        </Button>
      </div>
    </div>
  )
}
