// A tiny contribution ledger with dsh's slot rules: one winner per id, lower
// priority shadows, list order is `order` then registration order, and every
// registration is a disposer a cordis effect can own.

import { useSyncExternalStore } from 'react'

export interface RegisteredEntry<T> {
  readonly id: string
  readonly order: number
  readonly priority: number
  readonly value: T
}

interface Cell<T> extends RegisteredEntry<T> {
  readonly seq: number
}

export interface RegisterOptions {
  order?: number
  priority?: number
}

/** One id-keyed extension table. `register` returns the disposer that removes
 *  exactly that registration (a shadowed entry resumes when it runs). */
export class ExtensionRegistry<T> {
  private readonly cells = new Map<string, Cell<T>[]>()
  private readonly listeners = new Set<() => void>()
  private readonly subscribeFn = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  private seq = 0
  private snapshot: ReadonlyArray<RegisteredEntry<T>> | null = null

  register(id: string, value: T, options: RegisterOptions = {}): () => void {
    const cell: Cell<T> = {
      id,
      value,
      order: options.order ?? 0,
      priority: options.priority ?? 0,
      seq: this.seq++,
    }
    const list = this.cells.get(id)
    if (list) list.push(cell)
    else this.cells.set(id, [cell])
    this.changed()
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const current = this.cells.get(id)
      if (!current) return
      const at = current.indexOf(cell)
      if (at !== -1) current.splice(at, 1)
      if (current.length === 0) this.cells.delete(id)
      this.changed()
    }
  }

  /** Replace an existing id: registered one priority step below its winner. */
  override(id: string, value: T, options: RegisterOptions = {}): () => void {
    const winner = this.winner(id)
    return this.register(id, value, { ...options, priority: (winner?.priority ?? 0) - 1 })
  }

  get(id: string): T | undefined {
    return this.winner(id)?.value
  }

  has(id: string): boolean {
    return this.cells.has(id)
  }

  /** One row per id: the winning entry, list-ordered. */
  entries = (): ReadonlyArray<RegisteredEntry<T>> => {
    if (this.snapshot !== null) return this.snapshot
    const rows: Cell<T>[] = []
    for (const list of this.cells.values()) {
      const winner = list.reduce((a, b) => (b.priority < a.priority || (b.priority === a.priority && b.seq > a.seq) ? b : a))
      rows.push(winner)
    }
    rows.sort((a, b) => a.order - b.order || a.seq - b.seq)
    this.snapshot = rows
    return rows
  }

  subscribe = this.subscribeFn

  private winner(id: string): Cell<T> | undefined {
    const list = this.cells.get(id)
    if (!list || list.length === 0) return undefined
    return list.reduce((a, b) => (b.priority < a.priority || (b.priority === a.priority && b.seq > a.seq) ? b : a))
  }

  private changed(): void {
    this.snapshot = null
    for (const fn of [...this.listeners]) fn()
  }
}

/** Subscribe a component to one registry's winning rows. */
export function useRegistry<T>(registry: ExtensionRegistry<T>): ReadonlyArray<RegisteredEntry<T>> {
  return useSyncExternalStore(registry.subscribe, registry.entries)
}

/** Subscribe to the one winning value for an id. */
export function useRegistryValue<T>(registry: ExtensionRegistry<T>, id: string | null): T | undefined {
  const rows = useRegistry(registry)
  return id === null ? undefined : rows.find(row => row.id === id)?.value
}
