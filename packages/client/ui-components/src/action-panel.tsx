import { memo, useEffect, useRef, useState } from 'react'
import { useChatSelector, usePersonas, useUI } from '@lucky/client-runtime/stores/index.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { animateIn } from '@lucky/client-runtime/utils/animations/index.js'
import { petActions, type PetActionContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'

/** Panel geometry shared with style.css: 44px slots stacked gap-free with a
 *  4px inset top/bottom so eight rows (six fixed + 更多 + 退出) fill the
 *  360px pet window without clipping or shrinking the 44px icon targets. */
const ACTION_SLOT_HEIGHT = 44
const ACTION_SLOT_GAP = 0
const ACTION_PANEL_INSET = 4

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
  return Math.max(3, Math.floor((available + ACTION_SLOT_GAP) / (ACTION_SLOT_HEIGHT + ACTION_SLOT_GAP)))
}

/** Split ordered entries into scroll-free pages so even a large plugin set
 *  stays inside the overflow column without scrolling or clipping. */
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
 * Built-in functions stay fixed with 退出 pinned at the bottom; 更多 sits
 * directly above 退出 and opens the overflow column.
 */
function ActionPanelInner(): React.JSX.Element | null {
  const [uiState, dispatchUI] = useUI()
  const [personasState] = usePersonas()
  const ttsEnabled = useChatSelector(s => s.ttsEnabled)
  const actions = useRegistry(petActions)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [capacity, setCapacity] = useState(actionPanelCapacity)
  const [moreOpen, setMoreOpen] = useState(false)
  const [morePage, setMorePage] = useState(0)
  const focusFirstRef = useRef(false)

  useEffect(() => {
    const onResize = (): void => { setCapacity(actionPanelCapacity()) }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [])

  useEffect(() => {
    if (uiState.showMenu) return
    setMoreOpen(false)
    setMorePage(0)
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
  // The overflow column is anchored to the 更多 row above 退出, leaving one
  // exit row and the top inset out of its vertical fit budget.
  const morePages = paginateActions(overflowEntries, Math.max(2, capacity - 1))
  const safeMorePage = Math.min(morePage, morePages.length - 1)
  const currentMoreEntries = morePages[safeMorePage] ?? []
  const moreVisible = overflowEntries.length > 0 && moreOpen

  useEffect(() => {
    if (overflowEntries.length > 0) return
    setMoreOpen(false)
    setMorePage(0)
  }, [overflowEntries.length])

  useEffect(() => {
    if (!focusFirstRef.current) return
    focusFirstRef.current = false
    panelRef.current?.querySelector<HTMLButtonElement>('.action-icon')?.focus()
  }, [safeMorePage])

  if (!uiState.showMenu) return null

  function close(): void {
    dispatchUI({ type: 'set-show-menu', show: false, pos: null })
  }

  function changeMorePage(next: number): void {
    focusFirstRef.current = true
    setMorePage(Math.max(0, Math.min(next, morePages.length - 1)))
  }

  function toggleMore(): void {
    setMoreOpen(open => !open)
    setMorePage(0)
  }

  function navSlot(
    key: string,
    label: string,
    icon: IconName,
    onClick: () => void,
    expanded?: boolean,
  ): React.JSX.Element {
    return (
      <div key={key} className="action-slot">
        <button
          type="button"
          role="menuitem"
          className="action-icon"
          title={label}
          aria-label={label}
          {...(expanded === undefined
            ? {}
            : { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded })}
          onClick={onClick}
        >
          <Icon name={icon} />
        </button>
        <span className="action-label" aria-hidden="true">{label}</span>
      </div>
    )
  }

  function actionSlot(entry: (typeof visibleEntries)[number]): React.JSX.Element {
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
        <span className="action-label" aria-hidden="true">{label}</span>
      </div>
    )
  }

  return (
    <div
      ref={panelRef}
      className="action-panel"
      role="menu"
      aria-label="功能菜单"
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
      {moreVisible ? (
        <div className="action-panel-more" role="menu" aria-label="更多功能">
          {currentMoreEntries.map(actionSlot)}
          {safeMorePage > 0
            ? navSlot('nav:prev', '上一页', 'arrow-left', () => { changeMorePage(safeMorePage - 1) })
            : null}
          {safeMorePage < morePages.length - 1
            ? navSlot('nav:next', '下一页', 'arrow-right', () => { changeMorePage(safeMorePage + 1) })
            : null}
        </div>
      ) : null}
      {fixedEntries.map(actionSlot)}
      {overflowEntries.length > 0
        ? navSlot('nav:more', '更多', 'more', toggleMore, moreVisible)
        : null}
      {exitEntry === undefined ? null : actionSlot(exitEntry)}
    </div>
  )
}

export const ActionPanel = memo(ActionPanelInner, () => true)
