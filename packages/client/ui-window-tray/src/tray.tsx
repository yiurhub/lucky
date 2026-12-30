/** Tray right-click popup window adapter. Boots the plugin registries
 *  (`ctx.trayItems` / `ctx.trayMenuConfig`), merges host-plugin rows fetched
 *  over `tray.menu`, tracks shell visibility state, and hands resolved rows to
 *  the shared `TrayMenu` component from `@lucky/ui-primitives/menu.js`. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type TrayMenuItem } from '@lucky/contracts/tray.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { trayClick, trayItems, trayMenuConfig, type TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { TrayMenu as TrayMenuView, type TrayMenuIcon, type TrayMenuSection } from '@lucky/ui-primitives/menu.js'
import { buildTrayModel, mergeTrayConfig, type TrayRow } from './model.js'

function rowIcon(row: TrayRow): TrayMenuIcon {
  if (row.icon !== undefined) return row.icon
  if (row.iconName !== undefined) return <Icon name={row.iconName as IconName} size={14} />
  return undefined
}

function sameVisible(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => a[key] === b[key])
}

function sameHostItems(a: readonly TrayMenuItem[], b: readonly TrayMenuItem[]): boolean {
  if (a.length !== b.length) return false
  return a.every((item, i) => {
    const next = b.at(i)
    return next !== undefined
      && item.id === next.id
      && item.label === next.label
      && item.icon === next.icon
      && item.group === next.group
      && item.type === next.type
      && item.order === next.order
      && item.checked === next.checked
      && item.enabled === next.enabled
  })
}

export function TrayMenu(): React.JSX.Element {
  const clientItems = useRegistry(trayItems)
  const configEntries = useRegistry(trayMenuConfig)
  const clickActions = useRegistry(trayClick)
  const clickActionsRef = useRef(clickActions)
  clickActionsRef.current = clickActions
  const config = useMemo(() => mergeTrayConfig(configEntries.map(entry => entry.value)), [configEntries])
  const [visibility, setVisibility] = useState<{ petVisible: boolean; visible: Record<string, boolean> }>({
    petVisible: false,
    visible: {},
  })
  const [hostItems, setHostItems] = useState<readonly TrayMenuItem[]>([])
  const [openTick, setOpenTick] = useState(0)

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
        if (!Array.isArray(body.items)) return
        setHostItems(prev => (sameHostItems(prev, body.items as TrayMenuItem[]) ? prev : body.items as TrayMenuItem[]))
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let alive = true
    const applyState = (next: { petVisible?: unknown; visible?: unknown }): void => {
      if (!alive) return
      const petVisible = next.petVisible === true
      const visible = typeof next.visible === 'object' && next.visible !== null
        ? next.visible as Record<string, boolean>
        : {}
      setVisibility(prev => (
        prev.petVisible === petVisible && sameVisible(prev.visible, visible)
          ? prev
          : { petVisible, visible }
      ))
    }
    const openMenu = (raw: unknown): void => {
      const next = (typeof raw === 'object' && raw !== null ? raw : {}) as { petVisible?: unknown; visible?: unknown }
      applyState(next)
      setOpenTick(t => t + 1)
      refreshHost()
    }
    void shell?.tray.state().then((state) => {
      if (!alive) return
      if (state.open) openMenu(state)
    }).catch(() => undefined)
    // Left-click on the tray icon: run the plugin-registered activation action
    // (the menu itself is right-click only). The shell queues the click until
    // this document reports ready, so a cold click is never lost.
    const activate = (raw: unknown): void => {
      const next = (typeof raw === 'object' && raw !== null ? raw : {}) as { petVisible?: unknown; visible?: unknown }
      const visible: Partial<Record<string, boolean>> = typeof next.visible === 'object' && next.visible !== null
        ? next.visible
        : {}
      const petVisible = next.petVisible === true
      const first = clickActionsRef.current.at(0)
      if (first === undefined) return
      const context: TrayMenuContext = {
        petVisible,
        isVisible: name => (name === 'pet' ? petVisible : visible[name] === true),
      }
      void Promise.resolve(first.value.run(context)).catch(() => undefined)
    }
    refreshHost()
    const off = onShellEvent('tray:open', (payload) => {
      openMenu(payload)
    })
    const offActivate = onShellEvent('tray:activate', activate)
    void shell?.tray.ready().catch(() => undefined)
    return () => {
      alive = false
      off()
      offActivate()
    }
  }, [refreshHost])

  const context = useMemo<TrayMenuContext>(() => ({
    petVisible: visibility.petVisible,
    isVisible: (name: string) => (name === 'pet' ? visibility.petVisible : visibility.visible[name]),
  }), [visibility])

  const model = useMemo(
    () => buildTrayModel({ clientItems, hostItems, context, hostClick }),
    [clientItems, hostItems, context, hostClick],
  )

  const sections = useMemo<TrayMenuSection<TrayMenuContext>[]>(() => model.map(section => ({
    id: section.id,
    rows: section.rows.map(row => ({
      id: row.id,
      label: row.label,
      icon: rowIcon(row),
      kind: row.kind,
      ...(row.checked === undefined ? {} : { checked: row.checked }),
      enabled: row.enabled,
      danger: row.danger,
      keepOpen: row.keepOpen,
      ...(row.panel === undefined ? {} : { panel: row.panel }),
      ...(row.run === undefined ? {} : { run: row.run }),
    })),
  })), [model])

  const close = useCallback(() => { void shell?.tray.close() }, [])
  const fit = useCallback((width: number, height: number) => { void shell?.tray.fit(width, height) }, [])

  return (
    <TrayMenuView
      sections={sections}
      context={context}
      config={config}
      onFit={fit}
      onClose={close}
      openTick={openTick}
    />
  )
}
