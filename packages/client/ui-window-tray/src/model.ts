/** Pure tray-menu resolution: merges window-plugin rows with host-plugin RPC
 *  rows, evaluates visibility/state functions against the live context, and
 *  groups/sorts rows into sections. Kept free of React so it is unit-tested
 *  directly. */
import type { ComponentType } from 'react'
import type { TrayMenuItem } from '@lucky/contracts/tray.js'
import type {
  TrayIcon,
  TrayItem,
  TrayMenuConfig,
  TrayMenuContext,
  TrayPanelProps,
} from '@lucky/client-runtime/plugins/host.js'
import type { RegisteredEntry } from '@lucky/client-runtime/plugins/registry.js'

export type TrayRowKind = 'item' | 'checkbox' | 'separator'

export interface TrayRow {
  id: string
  label: string
  /** Client-plugin icon (component or React node), rendered as-is. */
  icon?: TrayIcon
  /** Host-plugin icon name (serialized over RPC), rendered via `Icon`. */
  iconName?: string
  kind: TrayRowKind
  checked?: boolean
  enabled: boolean
  danger: boolean
  keepOpen: boolean
  /** Level-2 panel component; rendered in the left panel when active. */
  panel?: ComponentType<TrayPanelProps>
  run?: () => void | Promise<void>
}

export interface TraySection {
  id: string
  rows: TrayRow[]
}

export interface TrayModelInput {
  clientItems: ReadonlyArray<RegisteredEntry<TrayItem>>
  hostItems: readonly TrayMenuItem[]
  context: TrayMenuContext
  /** Dispatch a host row click back through the `tray.click` RPC. */
  hostClick?: (id: string) => void | Promise<void>
}

type Resolvable<T> = T | ((context: TrayMenuContext) => T)

function resolve<T>(value: Resolvable<T> | undefined, context: TrayMenuContext): T | undefined {
  return typeof value === 'function' ? (value as (context: TrayMenuContext) => T)(context) : value
}

function resolveBool(value: Resolvable<boolean> | undefined, context: TrayMenuContext, fallback: boolean): boolean {
  const resolved = resolve(value, context)
  return resolved === undefined ? fallback : resolved
}

interface PendingRow {
  group: string
  order: number
  seq: number
  row: TrayRow
}

function sep(id: string): TrayRow {
  return { id, label: '', kind: 'separator', enabled: true, danger: false, keepOpen: false }
}

/** Collapse adjacent separators and trim leading/trailing ones within a group. */
function finalizeRows(rows: TrayRow[]): TrayRow[] {
  const out: TrayRow[] = []
  for (const row of rows) {
    if (row.kind === 'separator' && (out.length === 0 || out[out.length - 1].kind === 'separator')) continue
    out.push(row)
  }
  while (out.length > 0 && out[out.length - 1].kind === 'separator') out.pop()
  return out
}

/** Resolve client + host rows into ordered sections (groups). Rows sharing a
 *  `group` render together; sections sort by their lowest row order, rows
 *  inside a section by order then registration sequence. */
export function buildTrayModel(input: TrayModelInput): TraySection[] {
  const { context, hostClick } = input
  const pending: PendingRow[] = []
  let seq = 0

  for (const entry of input.clientItems) {
    const item = entry.value
    if (item.visible?.(context) === false) continue
    const group = item.group ?? 'plugins'
    const order = item.order ?? 100
    if (item.type === 'separator') {
      pending.push({ group, order, seq: seq++, row: sep(`separator:${entry.id}`) })
      continue
    }
    const kind: TrayRowKind = item.type === 'checkbox' ? 'checkbox' : 'item'
    pending.push({
      group,
      order,
      seq: seq++,
      row: {
        id: entry.id,
        label: resolve(item.label, context) ?? '',
        ...(item.icon === undefined ? {} : { icon: item.icon }),
        kind,
        ...(kind === 'checkbox' ? { checked: resolveBool(item.checked, context, false) } : {}),
        enabled: resolveBool(item.enabled, context, true),
        danger: item.danger === true,
        keepOpen: item.keepOpen === true,
        ...(item.panel === undefined ? {} : { panel: item.panel }),
        ...(item.run === undefined ? {} : { run: () => item.run?.(context) }),
      },
    })
  }

  for (const item of input.hostItems) {
    const group = item.group ?? 'plugins'
    const order = item.order ?? 100
    if (item.type === 'separator') {
      pending.push({ group, order, seq: seq++, row: sep(`host-sep:${item.id}:${seq}`) })
      continue
    }
    const kind: TrayRowKind = item.type === 'checkbox' ? 'checkbox' : 'item'
    pending.push({
      group,
      order,
      seq: seq++,
      row: {
        id: item.id,
        label: item.label,
        ...(item.icon === undefined ? {} : { iconName: item.icon }),
        kind,
        ...(kind === 'checkbox' ? { checked: item.checked === true } : {}),
        enabled: item.enabled !== false,
        danger: false,
        keepOpen: false,
        ...(hostClick === undefined ? {} : { run: () => hostClick(item.id) }),
      },
    })
  }

  const groups = new Map<string, PendingRow[]>()
  for (const row of pending) {
    const list = groups.get(row.group)
    if (list === undefined) groups.set(row.group, [row])
    else list.push(row)
  }

  const sections: Array<{ id: string; order: number; seq: number; rows: TrayRow[] }> = []
  for (const [id, list] of groups) {
    const sorted = [...list].sort((a, b) => a.order - b.order || a.seq - b.seq)
    const rows = finalizeRows(sorted.map(p => p.row))
    if (rows.length === 0) continue
    sections.push({
      id,
      order: sorted[0]?.order ?? 100,
      seq: Math.min(...sorted.map(p => p.seq)),
      rows,
    })
  }
  sections.sort((a, b) => a.order - b.order || a.seq - b.seq)
  return sections.map(({ id, rows }) => ({ id, rows }))
}

/** Fold plugin-contributed menu configs (in registry order; later wins). */
export function mergeTrayConfig(configs: readonly TrayMenuConfig[]): TrayMenuConfig {
  const merged: TrayMenuConfig = {}
  for (const config of configs) {
    if (config.width !== undefined && Number.isFinite(config.width)) {
      merged.width = Math.max(140, Math.min(480, config.width))
    }
    if (config.scale !== undefined && Number.isFinite(config.scale)) {
      merged.scale = Math.max(0.75, Math.min(1.75, config.scale))
    }
  }
  return merged
}
