/** Tray contributions from host plugins. The registrations live with the
 *  Cordis tree; the tray window reads the list over the API and routes a click
 *  back to the owning handler. Host rows are level-1 only (serialized over
 *  RPC); level-2 panels are React components contributed by window plugins. */

import type { TrayMenuItem } from '@lucky/contracts/tray.js'

interface Entry {
  readonly item: TrayMenuItem
  readonly click?: () => void | Promise<void>
  readonly seq: number
}

const entries = new Map<string, Entry>()
let seq = 0

/** Register one row; the returned disposer is owned by the plugin's effect. */
export function registerTrayItem(item: TrayMenuItem, click?: () => void | Promise<void>): () => void {
  const entry: Entry = { item: { ...item }, ...(click === undefined ? {} : { click }), seq: seq++ }
  entries.set(item.id, entry)
  return () => {
    if (entries.get(item.id) === entry) entries.delete(item.id)
  }
}

/** The serializable menu rows, in tray order. */
export function listTrayItems(): TrayMenuItem[] {
  return [...entries.values()]
    .sort((a, b) => (a.item.order ?? 100) - (b.item.order ?? 100) || a.seq - b.seq)
    .map(entry => ({ ...entry.item }))
}

/** Invoke one row's handler; false when no live plugin owns the id. */
export async function invokeTrayItem(id: string): Promise<boolean> {
  const entry = entries.get(id)
  if (entry === undefined) return false
  await entry.click?.()
  return true
}

/** Drop every row before a tree reload; live plugins register again. */
export function clearTrayItems(): void {
  entries.clear()
}
