/** Shared state the pet window's slot plugins read. The window root owns the
 *  state/effects; each UI region is a separate Cordis plugin component. */

import { createContext, useContext } from 'react'
import type { Persona } from '@lucky/contracts/types.js'
import type { StageController } from '@lucky/live2d-stage/stage-component.js'
import type { UIAction } from '@lucky/client-runtime/stores/index.js'
import type { ToastMsg } from '@lucky/client-runtime/core/types.js'

export interface PetView {
  readonly persona: Persona | null
  readonly personaCount: number
  readonly initError: string | null
  readonly anchor: { x: number; y: number } | null
  readonly onStageReady: (controller: StageController) => void
  readonly onStageAnchor: (anchor: { x: number; y: number }) => void
  readonly toasts: ToastMsg[]
  readonly toastFading: Set<string>
  readonly dispatchUI: (action: UIAction) => void
}

export const PetViewContext = createContext<PetView | null>(null)

export function usePetView(): PetView {
  const view = useContext(PetViewContext)
  if (view === null) throw new Error('pet view: missing PetViewContext')
  return view
}
