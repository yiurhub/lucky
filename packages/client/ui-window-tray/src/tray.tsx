/** Tray right-click popup. Renders the `ctx.trayItems` registry (window
 *  plugins) merged with host-plugin rows from `tray.menu`, grouped and themed
 *  with the shared design tokens. Measures itself and asks the shell to fit;
 *  level-2 rows open in a panel to the left at the same height. */
import { isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { TRAY_MENU_PADDING, type TrayMenuItem } from '@lucky/contracts/tray.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { trayItems, trayMenuConfig, type TrayIcon, type TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { buildTrayModel, mergeTrayConfig, type TrayRow } from './model.js'
import css from './tray.module.css'

const ROW_SELECTOR = 'button[role="menuitem"], button[role="menuitemcheckbox"]'

function rowAttr(id: string): string {
  return `[data-row-id="${id.replace(/["\\]/g, '\\$&')}"]`
}

function isComponentIcon(value: TrayIcon): value is ComponentType<{ size?: number }> {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null && '$$typeof' in value && !isValidElement(value)
}

function renderRowIcon(row: TrayRow, size: number): ReactNode {
  if (row.icon !== undefined) {
    if (isComponentIcon(row.icon)) {
      const Component = row.icon
      return <Component size={size} />
    }
    return <>{row.icon}</>
  }
  if (row.iconName !== undefined) return <Icon name={row.iconName as IconName} size={size} />
  return null
}

export function TrayMenu(): React.JSX.Element {
  const clientItems = useRegistry(trayItems)
  const configEntries = useRegistry(trayMenuConfig)
  const config = useMemo(() => mergeTrayConfig(configEntries.map(entry => entry.value)), [configEntries])
  const [visibility, setVisibility] = useState<{ petVisible: boolean; visible: Record<string, boolean> }>({
    petVisible: false,
    visible: {},
  })
  const [hostItems, setHostItems] = useState<readonly TrayMenuItem[]>([])
  const [openTick, setOpenTick] = useState(0)
  const [activeId, setActiveId] = useState<string | null>(null)
  const openRef = useRef(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const lastFit = useRef({ w: 0, h: 0, tick: -1 })

  const hostClick = useCallback(async (id: string): Promise<void> => {
    try {
      await invoke('tray.click', { id })
    } catch {
      /* backend unreachable — the menu still closes */
    }
  }, [])

  const refreshHost = useCallback(() => {
    void invoke<{ items?: TrayMenuItem[] }>('tray.menu', {})
      .then((body) => {
        if (Array.isArray(body.items)) setHostItems(body.items)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let alive = true
    const applyState = (next: { petVisible?: unknown; visible?: unknown }): void => {
      if (!alive) return
      setVisibility({
        petVisible: next.petVisible === true,
        visible: typeof next.visible === 'object' && next.visible !== null
          ? next.visible as Record<string, boolean>
          : {},
      })
    }
    const openMenu = (raw: unknown): void => {
      const next = (typeof raw === 'object' && raw !== null ? raw : {}) as { petVisible?: unknown; visible?: unknown }
      applyState(next)
      openRef.current = true
      setOpenTick(t => t + 1)
      setActiveId(null)
      refreshHost()
    }
    void shell?.tray.state().then((state) => {
      if (!alive) return
      if (state.open) openMenu(state)
    }).catch(() => undefined)
    refreshHost()
    const off = onShellEvent('tray:open', (payload) => {
      openMenu(payload)
    })
    return () => {
      alive = false
      off()
    }
  }, [refreshHost])

  const context = useMemo<TrayMenuContext>(() => ({
    petVisible: visibility.petVisible,
    isVisible: (name: string) => (name === 'pet' ? visibility.petVisible : visibility.visible[name]),
  }), [visibility])

  const sections = useMemo(
    () => buildTrayModel({ clientItems, hostItems, context, hostClick }),
    [clientItems, hostItems, context, hostClick],
  )

  const activeRow = useMemo(() => {
    if (activeId === null) return null
    for (const section of sections) {
      for (const row of section.rows) {
        if (row.id === activeId && row.panel !== undefined) return row
      }
    }
    return null
  }, [sections, activeId])

  useEffect(() => {
    if (activeId !== null && activeRow === null) setActiveId(null)
  }, [activeId, activeRow])

  // Report the measured content box whenever it changes while open (and once
  // per open tick, so an unchanged menu still gets its show trigger).
  useLayoutEffect(() => {
    if (!openRef.current) return
    const el = rootRef.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (w <= 0 || h <= 0) return
    const last = lastFit.current
    if (last.w === w && last.h === h && last.tick === openTick) return
    lastFit.current = { w, h, tick: openTick }
    void shell?.tray.fit(w, h)
  })

  useEffect(() => {
    if (openTick === 0) return
    const raf = window.requestAnimationFrame(() => {
      const first = rootRef.current?.querySelector<HTMLButtonElement>(`${ROW_SELECTOR}:not(:disabled)`)
      first?.focus()
    })
    return () => { window.cancelAnimationFrame(raf) }
  }, [openTick])

  const close = useCallback(() => { void shell?.tray.close() }, [])

  const runRow = useCallback((row: TrayRow): void => {
    if (!row.enabled) return
    if (row.panel !== undefined) {
      setActiveId(row.id)
      return
    }
    const result = row.run?.()
    if (row.keepOpen) {
      void result
      return
    }
    void Promise.resolve(result).finally(close)
  }, [close])

  const focusSibling = (current: HTMLElement, direction: 1 | -1 | 'first' | 'last'): void => {
    const panel = current.closest('[role="menu"]')
    if (!panel) return
    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>(ROW_SELECTOR)).filter(el => !el.disabled)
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

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    const target = event.target as HTMLElement
    const inSubmenu = target.closest('[data-submenu]') !== null
    if (event.key === 'ArrowRight' && inSubmenu && activeRow !== null) {
      event.preventDefault()
      const parentId = activeRow.id
      setActiveId(null)
      focusAfterFrame(rowAttr(parentId))
      return
    }
    const button = target.closest<HTMLButtonElement>(ROW_SELECTOR)
    if (!button) return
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
      case 'ArrowLeft': {
        if (inSubmenu) break
        const id = button.dataset.rowId
        if (id === undefined) break
        const row = sections.flatMap(section => section.rows).find(candidate => candidate.id === id)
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
    const vars: Record<string, string> = { '--tray-pad': `${TRAY_MENU_PADDING}px` }
    if (config.width !== undefined) vars['--tray-width'] = `${config.width}px`
    if (config.scale !== undefined) vars['--tray-scale'] = String(config.scale)
    return vars
  }, [config])
  const panelClass = config.width === undefined ? css.panel : `${css.panel} ${css.fixed}`

  // Flatten sections into rows + dividers so every section boundary gets a
  // divider without an explicit separator row.
  const mainEntries = useMemo(() => {
    const entries: Array<{ key: string; kind: 'divider' } | { key: string; kind: 'row'; row: TrayRow }> = []
    sections.forEach((section, index) => {
      if (index > 0) entries.push({ key: `divider:${section.id}`, kind: 'divider' })
      for (const row of section.rows) entries.push({ key: `${entries.length}:${row.id}`, kind: 'row', row })
    })
    return entries
  }, [sections])

  const PanelComponent = activeRow?.panel

  const renderRow = (row: TrayRow, index: number): React.JSX.Element => {
    if (row.kind === 'separator') {
      return <div key={`sep:${row.id}`} role="separator" className={css.separator} />
    }
    const isCheckbox = row.kind === 'checkbox'
    const hasPanel = row.panel !== undefined
    const active = hasPanel && activeRow?.id === row.id
    const className = [
      css.row,
      row.danger ? css.danger : '',
      active ? css.active : '',
      row.enabled ? '' : css.disabled,
    ].filter(Boolean).join(' ')
    return (
      <button
        key={`row:${row.id}`}
        type="button"
        role={isCheckbox ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={isCheckbox ? row.checked === true : undefined}
        aria-haspopup={hasPanel ? 'menu' : undefined}
        aria-expanded={hasPanel ? active : undefined}
        disabled={!row.enabled}
        data-row-id={row.id}
        className={className}
        style={{ ['--i' as string]: String(index) }}
        onClick={() => { runRow(row) }}
        onPointerEnter={() => {
          if (hasPanel) setActiveId(row.id)
          else if (activeId !== null) setActiveId(null)
        }}
      >
        <span className={css.icon} aria-hidden="true">
          {renderRowIcon(row, 16)}
        </span>
        <span className={css.label}>{row.label}</span>
        {isCheckbox ? (
          <span className={css.trailing} aria-hidden="true">
            {row.checked === true ? (
              <span className={css.check}>
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.2 8.4l3.1 3.1 6.5-7" />
                </svg>
              </span>
            ) : null}
          </span>
        ) : hasPanel ? (
          <span className={css.trailing} aria-hidden="true">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 3.5L5.5 8l4.5 4.5" />
            </svg>
          </span>
        ) : null}
      </button>
    )
  }

  return (
    <div
      key={`open:${openTick}`}
      ref={rootRef}
      className={css.root}
      style={style}
      onKeyDown={onKeyDown}
      onPointerLeave={() => { if (activeId !== null) setActiveId(null) }}
    >
      {PanelComponent !== undefined && activeRow !== null ? (
        <div key={`panel:${activeRow.id}`} className={panelClass} role="menu" aria-label={activeRow.label} data-submenu="">
          <PanelComponent context={context} close={close} />
        </div>
      ) : null}
      <div className={panelClass} role="menu" aria-label="Lucky">
        {mainEntries.length === 0 ? (
          <div className={css.empty}>菜单为空</div>
        ) : (
          mainEntries.map((entry, index) => (entry.kind === 'divider'
            ? <div key={entry.key} role="separator" className={css.separator} />
            : renderRow(entry.row, index)))
        )}
      </div>
    </div>
  )
}
