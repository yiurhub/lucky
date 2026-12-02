/** Slot ledger — dsh's browser composition primitive. A plugin registers a
 *  component into a named slot; a window owns the slot regions and renders
 *  every occupant through Cordis effects. */

import { Suspense, createElement, memo, type ComponentType } from 'react'
import { ExtensionRegistry, useRegistry } from './registry.js'

export interface SlotContribution {
  readonly slot: string
  readonly component: ComponentType
}

export const slots = new ExtensionRegistry<SlotContribution>()

/** Register one component into a slot; the returned disposer is effect-owned.
 *  The component is memoized once here: slot occupants take no props, so a
 *  window root re-rendering for unrelated state (the pet's chat stream) must
 *  not re-render every region. A region that depends on that state subscribes
 *  to it itself. */
export function registerSlot(slot: string, id: string, component: ComponentType, order = 0): () => void {
  return slots.register(`${slot}:${id}`, { slot, component: memo(component) }, { order })
}

/** Render every component registered into one slot. Memoized on the name so
 *  a parent render that did not touch the registry stops here. */
export const Slot = memo(function Slot({ name }: { name: string }): React.JSX.Element {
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
})
