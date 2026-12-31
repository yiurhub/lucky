import { memo, useEffect, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useChatSelector, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { animateIn } from '@lucky/client-runtime/utils/animations/index.js'
import { petActions, type PetActionContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'

/** Panel geometry mirrored from style.css: 40px slots with 4px gaps and 6px
 *  symmetrical insets fit eight rows (six fixed + 更多 + 退出) in the 360px
 *  pet window (8*40 + 7*4 + 2*6 = 360) without clipping. */
const ACTION_SLOT_SIZE = 40
const ACTION_SLOT_GAP = 4
const ACTION_ROW_PITCH = ACTION_SLOT_SIZE + ACTION_SLOT_GAP
const ACTION_PANEL_INSET = 6

/** Built-in panel functions stay pinned in the main column; newly registered
 *  plugin actions and visibility-triggered entries (expression stack controls)
 *  fold into the 更多 overflow column. */
const FIXED_ACTION_IDS = new Set([
  'core:persona',
  'core:tts',
  'live2d:models',
  'core:pin',
  'core:console',
  'core:agents',
])
/** Always pinned as the bottom row of the main column. */
const EXIT_ACTION_ID = 'core:exit'

/** Slots that fit inside the pet window without scrolling or clipping. */
function actionPanelCapacity(): number {
  const height = typeof window === 'undefined' ? 360 : window.innerHeight
  const available = height - ACTION_PANEL_INSET * 2
  return Math.max(3, Math.floor((available + ACTION_SLOT_GAP) / ACTION_ROW_PITCH))
}

/**
 * Right-click action toolbar. It owns no menu functions: every row is a
 * `ctx.petActions` contribution from its own Cordis plugin, and the panel
 * only resolves order/label/icon/visibility against the live store snapshot.
 * Built-in functions stay fixed with 退出 pinned at the bottom; 更多 sits
 * directly above 退出 and opens the wheel-scrollable overflow column
 * (scrollbar hidden).
 */
function ActionPanelInner(): React.JSX.Element | null {
  const t = useT(NS)
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const actions = useRegistry(petActions)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [capacity, setCapacity] = useState(actionPanelCapacity)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreOffset, setMoreOffset] = useState(0)

  useEffect(() => {
    const onResize = (): void => { setCapacity(actionPanelCapacity()) }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [])

  useEffect(() => {
    if (uiState.showMenu) return
    setMoreOpen(false)
    setMoreOffset(0)
  }, [uiState.showMenu])

  useEffect(() => {
    if (!uiState.showMenu) return
    // Open: fade + slide-up via animejs. Fall back to CSS keyframe if the
    // user has prefers-reduced-motion on (animateIn is a no-op then).
    animateIn(panelRef.current, { fromY: 6, durationMs: 180 })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dispatchUI({ type: 'set-show-menu', show: false, pos: null })
    }
    const onClick = (e: MouseEvent): void => {
      if (panelRef.current && panelRef.current.contains(e.target as Node)) return
      dispatchUI({ type: 'set-show-menu', show: false, pos: null })
    }
    window.addEventListener('keydown', onKey)
    const t = setTimeout(() => { window.addEventListener('mousedown', onClick) }, 0)
    return () => {
      window.removeEventListener('keydown', onKey)
      clearTimeout(t)
      window.removeEventListener('mousedown', onClick)
    }
  }, [uiState.showMenu, dispatchUI])

  const context: PetActionContext = {
    alwaysOnTop: uiState.settings?.alwaysOnTop ?? true,
    personaId: personasState.current?.id ?? null,
    personaName: personasState.current?.name ?? null,
    ttsEnabled,
  }
  const visibleEntries = actions
    .filter(entry => entry.value.visible?.(context) !== false)
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) =>
      (left.entry.value.order ?? left.entry.order) - (right.entry.value.order ?? right.entry.order)
      || left.index - right.index)
    .map(item => item.entry)
  const fixedEntries = visibleEntries.filter(entry => FIXED_ACTION_IDS.has(entry.id))
  const exitEntry = visibleEntries.find(entry => entry.id === EXIT_ACTION_ID)
  const overflowEntries = visibleEntries.filter(entry => !FIXED_ACTION_IDS.has(entry.id) && entry.id !== EXIT_ACTION_ID)
  const moreVisible = overflowEntries.length > 0 && moreOpen
  const moreRows = Math.max(1, capacity - 1)
  const moreViewportHeight = moreRows * ACTION_SLOT_SIZE + (moreRows - 1) * ACTION_SLOT_GAP
  const moreContentHeight = overflowEntries.length * ACTION_SLOT_SIZE
    + Math.max(0, overflowEntries.length - 1) * ACTION_SLOT_GAP
  const maxMoreOffset = Math.max(0, moreContentHeight - moreViewportHeight)

  useEffect(() => {
    if (overflowEntries.length > 0) return
    setMoreOpen(false)
    setMoreOffset(0)
  }, [overflowEntries.length])

  if (!uiState.showMenu) return null

  function close(): void {
    dispatchUI({ type: 'set-show-menu', show: false, pos: null })
  }

  function toggleMore(): void {
    setMoreOpen(open => !open)
    setMoreOffset(0)
  }

  function scrollMore(delta: number): void {
    setMoreOffset(offset => Math.max(0, Math.min(maxMoreOffset, offset + delta)))
  }

  function keepMoreRowVisible(index: number): void {
    const top = index * ACTION_ROW_PITCH
    const bottom = top + ACTION_SLOT_SIZE
    setMoreOffset((offset) => {
      if (top < offset) return top
      if (bottom > offset + moreViewportHeight) return Math.min(maxMoreOffset, bottom - moreViewportHeight)
      return offset
    })
  }

  function actionSlot(
    entry: (typeof visibleEntries)[number],
    moreIndex?: number,
  ): React.JSX.Element {
    const action = entry.value
    const label = typeof action.label === 'function' ? action.label(context) : action.label
    const icon = typeof action.icon === 'function' ? action.icon(context) : action.icon
    return (
      <div key={entry.id} className="action-slot">
        <Tooltip label={label} side="left" delayMs={200} portal>
          <button
            type="button"
            role="menuitem"
            className="action-icon"
            aria-label={label}
            onFocus={moreIndex === undefined ? undefined : () => { keepMoreRowVisible(moreIndex) }}
            onClick={() => {
              void Promise.resolve(action.run(context)).finally(() => {
                if (action.keepOpen !== true) close()
              })
            }}
          >
            <Icon name={icon as IconName} />
          </button>
        </Tooltip>
      </div>
    )
  }

  function moreSlot(label: string, icon: IconName, onClick: () => void, expanded?: boolean): React.JSX.Element {
    return (
      <div key="nav:more" className="action-slot">
        <Tooltip label={label} side="left" delayMs={200} portal>
          <button
            type="button"
            role="menuitem"
            className="action-icon"
            aria-label={label}
            {...(expanded === undefined
              ? {}
              : { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded })}
            onClick={onClick}
          >
            <Icon name={icon} />
          </button>
        </Tooltip>
      </div>
    )
  }

  return (
    <div
      ref={panelRef}
      className="action-panel"
      role="menu"
      aria-label={t('action.menu')}
      onClick={(e) => { e.stopPropagation() }}
      onKeyDown={(e) => {
        const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])
        if (items.length === 0) return
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        let next = -1
        if (e.key === 'ArrowDown') next = (index + 1) % items.length
        else if (e.key === 'ArrowUp') next = (index - 1 + items.length) % items.length
        else if (e.key === 'Home') next = 0
        else if (e.key === 'End') next = items.length - 1
        if (next < 0) return
        e.preventDefault()
        e.stopPropagation()
        items[next]?.focus()
      }}
    >
      {moreVisible ? (
        <div
          className="action-panel-more"
          role="menu"
          aria-label={t('action.moreMenu')}
          style={{ maxHeight: moreViewportHeight }}
          onWheel={(e) => {
            if (e.deltaY === 0) return
            scrollMore(Math.sign(e.deltaY) * ACTION_ROW_PITCH)
          }}
        >
          <div
            className="action-panel-more-list"
            style={{ transform: `translateY(${-moreOffset}px)` }}
          >
            {overflowEntries.map((entry, index) => actionSlot(entry, index))}
          </div>
        </div>
      ) : null}
      {fixedEntries.map(entry => actionSlot(entry))}
      {overflowEntries.length > 0
        ? moreSlot(t('action.more'), 'more', toggleMore, moreVisible)
        : null}
      {exitEntry === undefined ? null : actionSlot(exitEntry)}
    </div>
  )
}

export const ActionPanel = memo(ActionPanelInner, () => true)
