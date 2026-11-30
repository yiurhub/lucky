/** Slot ledger — dsh's browser composition primitive. A plugin registers a
 *  component into a named slot; a window owns the slot regions and renders
 *  every occupant through Cordis effects. */

import { Suspense, createElement, type ComponentType } from 'react'
import { ExtensionRegistry, useRegistry } from './registry.js'

export interface SlotContribution {
  readonly slot: string
  readonly component: ComponentType
}

export const slots = new ExtensionRegistry<SlotContribution>()

/** Register one component into a slot; the returned disposer is effect-owned. */
export function registerSlot(slot: string, id: string, component: ComponentType, order = 0): () => void {
  return slots.register(`${slot}:${id}`, { slot, component }, { order })
}

/** Render every component registered into one slot. */
export function Slot({ name }: { name: string }): React.JSX.Element {
  const rows = useRegistry(slots)
  return (
    <>
      {rows
        .filter(row => row.value.slot === name)
        .map(row => (
          <Suspense key={row.id} fallback={null}>
            {createElement(row.value.component)}
          </Suspense>
        ))}
    </>
  )
}
