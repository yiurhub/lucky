import { memo, useEffect, useRef, useState } from 'react'
import { useChatSelector, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { animateIn } from '@lucky/client-runtime/utils/animations/index.js'
import { petActions, type PetActionContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

/** Panel geometry shared with style.css: slot 44px, gap 2px, panel padding 4px,
 *  and a 14px inset from both the bottom and an upper safe edge. */
const ACTION_SLOT_HEIGHT = 44
const ACTION_SLOT_GAP = 2
const ACTION_PANEL_PADDING = 4
const ACTION_PANEL_EDGE = 14

/** Slots that fit inside the pet window without scrolling or clipping. */
function actionPanelCapacity(): number {
  const height = typeof window === 'undefined' ? 360 : window.innerHeight
  const available = height - ACTION_PANEL_EDGE * 2 - ACTION_PANEL_PADDING * 2
  return Math.max(3, Math.floor((available + ACTION_SLOT_GAP) / (ACTION_SLOT_HEIGHT + ACTION_SLOT_GAP)))
}

/** Split ordered entries into scroll-free pages: every page reserves one slot
 *  for its navigation button (the first/last page one, middle pages two). */
function paginateActions<T>(entries: readonly T[], capacity: number): T[][] {
  if (entries.length <= capacity) return [entries.slice()]
  const pages: T[][] = [entries.slice(0, capacity - 1)]
  let index = pages[0]?.length ?? 0
  while (index < entries.length) {
    const remaining = entries.length - index
    const take = remaining <= capacity - 1 ? remaining : capacity - 2
    pages.push(entries.slice(index, index + take))
    index += take
  }
  return pages
}

/**
 * Right-click action toolbar. It owns no menu functions: every row is a
 * `ctx.petActions` contribution from its own Cordis plugin, and the panel
 * only resolves order/label/icon/visibility against the live store snapshot.
 * Actions beyond the window's fitted slots fold into paged 更多 / 返回 rows
 * instead of overflowing or scrolling.
 */
function ActionPanelInner(): React.JSX.Element | null {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const actions = useRegistry(petActions)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [capacity, setCapacity] = useState(actionPanelCapacity)
  const [page, setPage] = useState(0)
  const focusPageFirstRef = useRef(false)

  useEffect(() => {
    const onResize = (): void => { setCapacity(actionPanelCapacity()) }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [])

  useEffect(() => {
    if (uiState.showMenu) return
    setPage(0)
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
  const visibleEntries = actions.filter(entry => entry.value.visible?.(context) !== false)
  const pages = paginateActions(visibleEntries, capacity)
  const safePage = Math.min(page, pages.length - 1)
  const currentEntries = pages[safePage] ?? []

  useEffect(() => {
    if (!focusPageFirstRef.current) return
    focusPageFirstRef.current = false
    panelRef.current?.querySelector<HTMLButtonElement>('.action-icon')?.focus()
  }, [safePage])

  if (!uiState.showMenu) return null

  function close(): void {
    dispatchUI({ type: 'set-show-menu', show: false, pos: null })
  }

  function changePage(next: number): void {
    focusPageFirstRef.current = true
    setPage(Math.max(0, Math.min(next, pages.length - 1)))
  }

  function navSlot(key: string, label: string, icon: IconName, onClick: () => void): React.JSX.Element {
    return (
      <div key={key} className="action-slot">
        <button
          type="button"
          role="menuitem"
          className="action-icon"
          title={label}
          aria-label={label}
          onClick={onClick}
        >
          <Icon name={icon} />
        </button>
        <span className="action-label" aria-hidden="true">{label}</span>
      </div>
    )
  }

  return (
    <div
      ref={panelRef}
      className="action-panel"
      role="menu"
      onClick={(e) => { e.stopPropagation() }}
      onKeyDown={(e) => {
        const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('.action-icon') ?? [])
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
      {currentEntries.map((entry) => {
        const action = entry.value
        const label = typeof action.label === 'function' ? action.label(context) : action.label
        const icon = typeof action.icon === 'function' ? action.icon(context) : action.icon
        return (
          <div key={entry.id} className="action-slot">
            <button
              type="button"
              role="menuitem"
              className="action-icon"
              title={label}
              aria-label={label}
              onClick={() => {
                void Promise.resolve(action.run(context)).finally(() => {
                  if (action.keepOpen !== true) close()
                })
              }}
            >
              <Icon name={icon as IconName} />
            </button>
            <span className="action-label" aria-hidden="true">
              {label}
            </span>
          </div>
        )
      })}
      {safePage > 0
        ? navSlot('nav:back', '返回', 'arrow-left', () => { changePage(safePage - 1) })
        : null}
      {safePage < pages.length - 1
        ? navSlot('nav:more', '更多', 'more', () => { changePage(safePage + 1) })
        : null}
    </div>
  )
}

export const ActionPanel = memo(ActionPanelInner, () => true)
