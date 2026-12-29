/** Tray right-click popup window adapter. Boots the plugin registries
 *  (`ctx.trayItems` / `ctx.trayMenuConfig`), merges host-plugin rows fetched
 *  over `tray.menu`, tracks shell visibility state, and hands resolved rows to
 *  the shared `TrayMenu` component from `@lucky/ui-primitives/menu.js`. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { type TrayMenuItem } from '@lucky/contracts/tray.js'
import { invoke } from '@lucky/client-runtime/remote/index.js'
import { onShellEvent, shell } from '@lucky/client-runtime/host.js'
import { trayItems, trayMenuConfig, type TrayMenuContext } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { Icon, type IconName } from '@lucky/ui-primitives'
import { TrayMenu as TrayMenuView, type TrayMenuIcon, type TrayMenuSection } from '@lucky/ui-primitives/menu.js'
import { buildTrayModel, mergeTrayConfig, type TrayRow } from './model.js'

function rowIcon(row: TrayRow): TrayMenuIcon {
  if (row.icon !== undefined) return row.icon
  if (row.iconName !== undefined) return <Icon name={row.iconName as IconName} size={14} />
  return undefined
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
      setOpenTick(t => t + 1)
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
