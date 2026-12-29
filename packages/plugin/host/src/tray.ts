/** Tray contributions from host plugins. The registrations live with the
 *  Cordis tree; the tray window reads the list over the API and routes a click
 *  back to the owning handler by row id (child rows included). */

import type { TrayMenuChild, TrayMenuItem } from '@lucky/contracts/tray.js'

type ClickHandler = (id: string) => void | Promise<void>

interface Entry {
  readonly item: TrayMenuItem
  readonly click?: ClickHandler
  readonly seq: number
}

const entries = new Map<string, Entry>()
/** Child row id → owning entry, so a level-2 click reaches the same plugin. */
const childEntries = new Map<string, Entry>()
let seq = 0

function cloneChildren(children: readonly TrayMenuChild[] | undefined): TrayMenuChild[] | undefined {
  if (children === undefined || children.length === 0) return undefined
  return [...children]
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    .map(child => ({ ...child }))
}

function cloneItem(item: TrayMenuItem): TrayMenuItem {
  const children = cloneChildren(item.children)
  return { ...item, ...(children === undefined ? {} : { children }) }
}

/** Register one row; the returned disposer is owned by the plugin's effect.
 *  A click on any level-2 child calls the same handler with that child's id. */
export function registerTrayItem(item: TrayMenuItem, click?: ClickHandler): () => void {
  const cloned = cloneItem(item)
  const entry: Entry = { item: cloned, ...(click === undefined ? {} : { click }), seq: seq++ }
  entries.set(item.id, entry)
  for (const child of cloned.children ?? []) {
    if (child.id !== item.id) childEntries.set(child.id, entry)
  }
  return () => {
    if (entries.get(item.id) === entry) entries.delete(item.id)
    for (const child of cloned.children ?? []) {
      if (childEntries.get(child.id) === entry) childEntries.delete(child.id)
    }
  }
}

/** The serializable menu rows, in tray order. */
export function listTrayItems(): TrayMenuItem[] {
  return [...entries.values()]
    .sort((a, b) => (a.item.order ?? 100) - (b.item.order ?? 100) || a.seq - b.seq)
    .map(entry => cloneItem(entry.item))
}

/** Invoke one row's handler (a top-level or level-2 id); false when no live
 *  plugin owns the id. */
export async function invokeTrayItem(id: string): Promise<boolean> {
  const entry = entries.get(id) ?? childEntries.get(id)
  if (entry === undefined) return false
  await entry.click?.(id)
  return true
}

/** Drop every row before a tree reload; live plugins register again. */
export function clearTrayItems(): void {
  entries.clear()
  childEntries.clear()
}
