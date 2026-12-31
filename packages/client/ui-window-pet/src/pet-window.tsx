/** Pet window body. Owns the window root and composes its regions from
 *  separate Cordis slot plugins; everything inside the live2d window arrives
 *  through ctx.slots, not a hardcoded component tree. Dynamically imported by
 *  the pet plugin only in the pet document, so pixi and the window frame never
 *  enter the tray document's chunk graph. */

import { lazy, Suspense, useEffect } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { registerSlot } from '@lucky/client-runtime/plugins/slots.js'
import { StoresProvider, useInit, usePersonas } from '@lucky/client-runtime/stores/index.js'
import { shell } from '@lucky/client-runtime/host.js'
import { mountWindow } from '@lucky/ui-window/mount.js'
import * as personaMenu from './menu/persona.js'
import * as ttsMenu from './menu/tts.js'
import * as live2dMenu from './menu/live2d.js'
import * as pinMenu from './menu/pin.js'
import * as consoleMenu from './menu/console.js'
import * as agentsMenu from './menu/agents.js'
import * as exitMenu from './menu/exit.js'
import { preloadStageRuntime } from '@lucky/live2d-stage/stage.js'

const Component = lazy(() => import('./pet.js'))

const MENU = [personaMenu, ttsMenu, live2dMenu, pinMenu, consoleMenu, agentsMenu, exitMenu] as const

const FEATURES = [
  { id: 'stage', slot: 'pet.stage', load: () => import('./pet-slots.js').then(m => ({ default: m.StageSlot })) },
  { id: 'input', slot: 'pet.input', load: () => import('./pet-slots.js').then(m => ({ default: m.InputSlot })) },
  { id: 'actions', slot: 'pet.actions', load: () => import('./pet-slots.js').then(m => ({ default: m.ActionsSlot })) },
  { id: 'toasts', slot: 'pet.toasts', load: () => import('./pet-slots.js').then(m => ({ default: m.ToastsSlot })) },
  { id: 'surfaces', slot: 'pet.surfaces', load: () => import('./pet-slots.js').then(m => ({ default: m.SurfacesSlot })) },
  { id: 'overlay', slot: 'pet.overlay', load: () => import('./pet-slots.js').then(m => ({ default: m.OverlaySlot })) },
] as const

/** Boot loads (settings, persona triple, model availability) mounted directly
 *  in the window root so they start as soon as the tiny root renders — without
 *  waiting for the lazy conversation body below. */
function InitEffects(): null {
  useInit()
  return null
}

/** Report the session persona's model availability to the desktop shell. The
 *  shell owns the pet window and reveals it only for a persona that binds (or
 *  id-matches) an installed model; a browser has no shell. */
function PetModelAvailability(): null {
  const [personasState] = usePersonas()
  const hasModel = personasState.hasModel
  useEffect(() => {
    if (shell === null || hasModel === null) return
    void shell.window.setPetModelAvailable(hasModel)
  }, [hasModel])
  return null
}

export function mountPetWindow(ctx: Context): void {
  // Start the Cubism core download while the React root boots; the stage
  // otherwise waits for it after mount.
  preloadStageRuntime()
  for (const menu of MENU) {
    ctx.plugin({ name: menu.name, apply: menu.apply })
  }
  for (const feature of FEATURES) {
    const SlotComponent = lazy(feature.load)
    ctx.plugin({
      name: `pet:${feature.id}`,
      apply: (slotCtx: Context) => {
        slotCtx.effect(() => registerSlot(feature.slot, feature.id, SlotComponent))
      },
    })
  }
  ctx.effect(() => mountWindow(() => (
    <StoresProvider>
      <InitEffects />
      <PetModelAvailability />
      <Suspense fallback={null}><Component /></Suspense>
    </StoresProvider>
  )))
}
