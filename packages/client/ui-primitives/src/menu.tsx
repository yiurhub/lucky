/** Shared menu UI library. Panel/list components built on dsh's production
 *  Menu primitives (row buttons, surface material, icons, transitions) so
 *  every menu — the tray popup and plugin panels — shares one look, one
 *  keyboard/disabled/danger contract and one theme token set. Kept out of the
 *  primitives barrel so dsh's component graph loads only in menu documents. */
import {
  forwardRef,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { useT } from '@lucky/client-runtime/i18n.js'
import { NS } from './locales.js'
import {
  IconCheckOutlineRegular,
  Menu as DshMenu,
  MenuGroup,
  MenuItemButton,
  MenuSurface,
  MENU_TRANSITION_MS,
  observeStickyMenuGroups,
  type MenuEntry,
  type MenuItemButtonProps,
  type MenuLabel,
  type MenuSurfaceProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { installIconSprite } from './icon-sprite.js'
import css from './menu.module.css'

// dsh's menu rows render their check/chevron glyphs from the shared icon
// sprite; install it with the first menu component this document loads.
void installIconSprite()

export {
  DshMenu as Menu,
  MenuGroup,
  MenuItemButton,
  MenuSurface,
  MENU_TRANSITION_MS,
  observeStickyMenuGroups,
}
export type { MenuEntry, MenuItemButtonProps, MenuLabel, MenuSurfaceProps }
export type {
  MenuItem as MenuDataItem,
  MenuSeparator as MenuSeparatorEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Props for a menu panel (a `MenuSurface` card with dsh's list chrome). */
export type MenuPanelProps = MenuSurfaceProps

/** Menu card surface: material, radius, elevation, padding and width bounds. */
export const MenuPanel = forwardRef<HTMLDivElement, MenuPanelProps>(function MenuPanel(
  { compact = false, className, ...props },
  ref,
) {
  const classes = [css.panel, compact ? css.compact : '', className ?? ''].filter(Boolean).join(' ')
  return <MenuSurface ref={ref} compact={compact} className={classes} {...props} />
})

/** Props for one Lucky menu row — the dsh `MenuItemButton` row plus menu-library
 *  conveniences (component icons, checkbox check, submenu indicator). */
export interface MenuItemProps {
  children: ReactNode
  icon?: ReactNode
  shortcut?: MenuItemButtonProps['shortcut']
  danger?: boolean
  disabled?: boolean
  disabledReason?: string
  current?: boolean
  separatorBefore?: boolean
  /** Trailing check mark (checkbox or selected row). */
  checked?: boolean
  /** Row opens a level-2 panel: renders the submenu affordance. */
  hasSubmenu?: boolean
  /** Whether the opened level-2 panel belongs to this row. */
  expanded?: boolean
  /** Reserve the leading icon column when this row carries no icon. */
  reserveIcon?: boolean
  onSelect: () => void
}

interface MenuRowExtras {
  'aria-haspopup'?: 'menu'
  'aria-expanded'?: boolean
}
/** `MenuItemButton` forwards extra button attributes to dsh's MenuRow at
 *  runtime (the row reads `aria-haspopup` to draw its chevron); its prop type
 *  omits the ARIA pair. */
type ExtensibleMenuItemButton = (props: MenuItemButtonProps & MenuRowExtras) => React.JSX.Element

/** One menu row rendered on dsh's `MenuItemButton` (hover/focus fill, danger
 *  colors, disabled handling, icon column, shortcut keys and submenu arrow). */
export function MenuItem({
  children,
  icon,
  shortcut,
  danger,
  disabled,
  disabledReason,
  current,
  separatorBefore,
  checked,
  hasSubmenu,
  expanded,
  reserveIcon,
  onSelect,
}: MenuItemProps): React.JSX.Element {
  const Row: ExtensibleMenuItemButton = MenuItemButton
  const leading = icon ?? (reserveIcon === true ? <span aria-hidden="true" className={css.iconPlaceholder} /> : undefined)
  return (
    <Row
      icon={leading}
      shortcut={shortcut}
      danger={danger}
      disabled={disabled}
      disabledReason={disabledReason}
      current={current}
      separatorBefore={separatorBefore}
      {...(hasSubmenu === true ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': expanded === true } : {})}
      onSelect={onSelect}
    >
      <span className={css.rowContent}>
        <span className={css.rowLabel}>{children}</span>
        {checked === true ? <IconCheckOutlineRegular size={14} className={css.check} /> : null}
      </span>
    </Row>
  )
}

/** Hairline separator matching dsh's menu rows. */
export function MenuSeparator({ className }: { className?: string }): React.JSX.Element {
  return <div role="separator" className={className === undefined ? css.separator : `${css.separator} ${className}`} />
}

/* ── System tray right-click menu ─────────────────────────────────────────
 * A distinct component from the anchored `Menu`: the tray popup lives in its
 * own window, keeps a level-1 panel with a level-2 panel to its left at the
 * same height, accepts a rendered component as the level-2 panel, reports its
 * measured box to the shell; each open remounts the panels and refits. */

/** Context a level-2 panel component receives. */
export interface TrayMenuItemPanelProps<C = unknown> {
  /** Close the tray popup (call after an action). */
  close: () => void
  /** Caller-supplied menu context (window visibility, etc.). */
  context: C
}

/** A tray row icon: a React component (rendered with `{ size }`) or any node. */
export type TrayMenuIcon = ComponentType<{ size?: number }> | ReactNode

/** One row of the system tray menu. */
export interface TrayMenuRow<C = unknown> {
  id: string
  label: ReactNode
  icon?: TrayMenuIcon
  kind?: 'item' | 'checkbox' | 'separator'
  checked?: boolean
  enabled?: boolean
  danger?: boolean
  keepOpen?: boolean
  /** Level-2 panel rendered to the left when this row is hovered/activated. */
  panel?: ComponentType<TrayMenuItemPanelProps<C>>
  run?: () => void | Promise<void>
}

export interface TrayMenuSection<C = unknown> {
  id: string
  rows: readonly TrayMenuRow<C>[]
}

export interface TrayMenuSizeConfig {
  /** Fixed panel width in CSS px; omitted = content-adaptive. */
  width?: number
  /** Multiplier on row height/type/icon size. */
  scale?: number
}

export interface TrayMenuProps<C = unknown> {
  sections: readonly TrayMenuSection<C>[]
  context: C
  config?: TrayMenuSizeConfig
  /** Report the measured content box; the shell anchors and shows the popup. */
  onFit?: (width: number, height: number) => void
  /** Dismiss the popup (Escape or a completed non-keepOpen action). */
  onClose: () => void
  /** Increments per open; remounts panels so stale state clears and refits. */
  openTick?: number
  emptyLabel?: ReactNode
}

const TRAY_ROW_SELECTOR = 'button[role="menuitem"]'

function trayRowAttr(id: string): string {
  return `[data-row-id="${id.replace(/["\\]/g, '\\$&')}"]`
}

function isMenuComponentIcon(value: unknown): value is ComponentType<{ size?: number }> {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null && '$$typeof' in value && !isValidElement(value)
}

/** The system tray right-click menu component, built on the shared
 *  MenuPanel/MenuItem rows. */
export function TrayMenu<C = unknown>({
  sections,
  context,
  config,
  onFit,
  onClose,
  openTick = 0,
  emptyLabel,
}: TrayMenuProps<C>): React.JSX.Element {
  const t = useT(NS)
  // The active row is scoped to one openTick so a reopen never paints the
  // previous open's submenu before the effect/state flush.
  const [active, setActive] = useState<{ id: string; tick: number } | null>(null)
  const [keyboardNav, setKeyboardNav] = useState(false)
  const activeId = active !== null && active.tick === openTick ? active.id : null
  const setActiveId = useCallback((id: string | null): void => {
    setActive(id === null ? null : { id, tick: openTick })
  }, [openTick])
  const rootRef = useRef<HTMLDivElement | null>(null)
  const lastFit = useRef({ w: 0, h: 0, tick: -1 })
  const open = openTick > 0

  useEffect(() => {
    if (activeId === null) return
    const exists = sections.some(section => section.rows.some(row => row.id === activeId && row.panel !== undefined))
    if (!exists) setActiveId(null)
  }, [sections, activeId, setActiveId])

  // Report the measured box after the first painted frame (double rAF) and
  // whenever content size changes (async plugin panels included), so the shell
  // never reveals an unpainted menu or forces a layout read per render.
  const fitRaf = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const el = rootRef.current
    if (!el) return
    const measure = (): void => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (w <= 0 || h <= 0) return
      const last = lastFit.current
      if (last.w === w && last.h === h && last.tick === openTick) return
      lastFit.current = { w, h, tick: openTick }
      onFit?.(w, h)
    }
    const schedule = (): void => {
      if (fitRaf.current !== null) return
      fitRaf.current = requestAnimationFrame(() => {
        fitRaf.current = requestAnimationFrame(() => {
          fitRaf.current = null
          measure()
        })
      })
    }
    schedule()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (fitRaf.current !== null) cancelAnimationFrame(fitRaf.current)
        fitRaf.current = null
      }
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    return () => {
      observer.disconnect()
      if (fitRaf.current !== null) cancelAnimationFrame(fitRaf.current)
      fitRaf.current = null
    }
  }, [open, openTick, onFit])

  // A mouse-opened popup leaves no row focused (so nothing paints as
  // selected); a stale focus from the previous open is dropped first.
  useLayoutEffect(() => {
    if (!open) return
    setKeyboardNav(false)
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) active.blur()
  }, [openTick, open])

  // Keyboard walks the menu from document focus (body when nothing focused)
  // and moves into rows only when an arrow/home/end key asks for it. The
  // listener stays bound for the whole open instead of rebinding per render.
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {})
  keyHandlerRef.current = handleKeyDown
  useEffect(() => {
    if (!open) return
    const listener = (event: KeyboardEvent): void => { keyHandlerRef.current(event) }
    window.addEventListener('keydown', listener)
    return () => { window.removeEventListener('keydown', listener) }
  }, [open])

  const close = useCallback(() => { onClose() }, [onClose])

  const rowsById = useMemo(() => {
    const map = new Map<string, TrayMenuRow<C>>()
    for (const section of sections) for (const row of section.rows) map.set(row.id, row)
    return map
  }, [sections])

  const activeRow = useMemo(() => {
    if (activeId === null) return null
    const row = rowsById.get(activeId)
    return row !== undefined && row.panel !== undefined ? row : null
  }, [activeId, rowsById])

  const runRow = useCallback((row: TrayMenuRow<C>): void => {
    if (row.enabled === false) return
    if (row.panel !== undefined) {
      setActiveId(row.id)
      return
    }
    const result = row.run?.()
    if (row.keepOpen === true) {
      void result
      return
    }
    void Promise.resolve(result).catch(() => undefined).finally(close)
  }, [close, setActiveId])

  const focusSibling = (current: HTMLElement, direction: 1 | -1 | 'first' | 'last'): void => {
    const panel = current.closest('[role="menu"]')
    if (!panel) return
    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>(TRAY_ROW_SELECTOR)).filter(el => !el.disabled)
    if (buttons.length === 0) return
    const index = buttons.indexOf(current as HTMLButtonElement)
    let next = 0
    if (direction === 'first') next = 0
    else if (direction === 'last') next = buttons.length - 1
    else next = (index + direction + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  const focusAfterFrame = (selector: string, scope: '[data-submenu]' | null = null): void => {
    window.requestAnimationFrame(() => {
      const host = scope === null ? rootRef.current : rootRef.current?.querySelector(scope)
      host?.querySelector<HTMLElement>(selector)?.focus()
    })
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    const target = event.target instanceof Element ? event.target : document.body
    if (target.closest('input, textarea, select, [contenteditable="true"]') !== null) return
    const inSubmenu = target.closest('[data-submenu]') !== null
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && inSubmenu && activeRow !== null) {
      event.preventDefault()
      const parentId = activeRow.id
      setActiveId(null)
      focusAfterFrame(trayRowAttr(parentId))
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End'
      || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
      setKeyboardNav(true)
    }
    const button = target.closest<HTMLButtonElement>(TRAY_ROW_SELECTOR)
    if (!button) {
      if (target !== document.body && target !== rootRef.current) return
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        const panel = rootRef.current?.querySelector<HTMLElement>('[role="menu"]:not([data-submenu])')
        if (!panel) return
        const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>(`${TRAY_ROW_SELECTOR}:not(:disabled)`))
        const next = event.key === 'ArrowUp' || event.key === 'End' ? buttons.at(-1) : buttons[0]
        next?.focus()
      }
      return
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusSibling(button, 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusSibling(button, -1)
        break
      case 'Home':
        event.preventDefault()
        focusSibling(button, 'first')
        break
      case 'End':
        event.preventDefault()
        focusSibling(button, 'last')
        break
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (inSubmenu) break
        const id = button.dataset.rowId
        if (id === undefined) break
        const row = rowsById.get(id)
        if (row === undefined || row.panel === undefined) break
        event.preventDefault()
        setActiveId(row.id)
        focusAfterFrame('button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])', '[data-submenu]')
        break
      }
      default:
        break
    }
  }

  const style = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {}
    if (config?.width !== undefined) vars['--tray-width'] = `${config.width}px`
    if (config?.scale !== undefined) vars['--tray-scale'] = String(config.scale)
    return vars
  }, [config?.width, config?.scale])
  const panelClass = config?.width === undefined ? css.trayPanel : `${css.trayPanel} ${css.trayFixed}`

  const mainEntries = useMemo(() => {
    const entries: Array<{ key: string; kind: 'divider' } | { key: string; kind: 'row'; row: TrayMenuRow<C> }> = []
    sections.forEach((section, index) => {
      if (index > 0) entries.push({ key: `divider:${section.id}`, kind: 'divider' })
      for (const row of section.rows) entries.push({ key: `${entries.length}:${row.id}`, kind: 'row', row })
    })
    return entries
  }, [sections])

  const mainHasIcon = useMemo(
    () => mainEntries.some(entry => entry.kind === 'row' && entry.row.kind !== 'separator' && entry.row.icon !== undefined),
    [mainEntries],
  )

  const renderRowIcon = (icon: TrayMenuIcon | undefined, size: number): ReactNode => {
    if (icon === undefined) return undefined
    if (isMenuComponentIcon(icon)) {
      const Component = icon
      return <Component size={size} />
    }
    return icon
  }
  const rowIconSize = Math.round(14 * (config?.scale ?? 1))

  const renderRow = (row: TrayMenuRow<C>, reserveIcon: boolean): React.JSX.Element => {
    if (row.kind === 'separator') return <MenuSeparator key={`sep:${row.id}`} />
    const hasPanel = row.panel !== undefined
    const active = hasPanel && activeId === row.id
    return (
      <div
        key={`row:${row.id}`}
        className={css.rowEntry}
        onPointerEnter={() => {
          if (hasPanel) setActiveId(row.id)
          else if (activeId !== null) setActiveId(null)
        }}
      >
        <MenuItem
          icon={renderRowIcon(row.icon, rowIconSize)}
          checked={row.kind === 'checkbox' ? row.checked === true : undefined}
          hasSubmenu={hasPanel}
          expanded={active}
          danger={row.danger === true}
          disabled={row.enabled === false}
          reserveIcon={reserveIcon}
          onSelect={() => { runRow(row) }}
        >
          {row.label}
        </MenuItem>
      </div>
    )
  }

  const PanelComponent = activeRow?.panel

  return (
    <div
      key={`open:${openTick}`}
      ref={rootRef}
      className={css.trayRoot}
      style={style}
      data-keyboard={keyboardNav ? 'true' : undefined}
      data-scaled={config?.scale !== undefined && config.scale !== 1 ? 'true' : undefined}
      onPointerDown={() => { if (keyboardNav) setKeyboardNav(false) }}
      onPointerLeave={() => { if (activeId !== null) setActiveId(null) }}
    >
      {PanelComponent !== undefined && activeRow !== null ? (
        <MenuPanel key={`panel:${activeRow.id}`} className={panelClass} role="menu" aria-label={typeof activeRow.label === 'string' ? activeRow.label : undefined} data-submenu="">
          <PanelComponent context={context} close={close} />
        </MenuPanel>
      ) : null}
      <MenuPanel className={panelClass} role="menu" aria-label="Lucky">
        {mainEntries.length === 0 ? (
          <div className={css.trayEmpty}>{emptyLabel ?? t('menu.empty')}</div>
        ) : (
          mainEntries.map((entry) => {
            if (entry.kind === 'divider') return <MenuSeparator key={entry.key} />
            if (entry.row.kind === 'separator') return <MenuSeparator key={entry.key} />
            return renderRow(entry.row, mainHasIcon)
          })
        )}
      </MenuPanel>
    </div>
  )
}
