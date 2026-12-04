/** Shared backend bootstrap. `initCoreServices` is the single entry both
 *  `src/index.ts` and `src/api/server.ts` call; it
 *  delegates to `setup()` (this dir) which drives the async boot phases. */

import { setup } from './setup.js'
import { installProcessLog } from '@lucky/util-core'

/** Boot the process: install the process-event log sink, then run the
 *  async phase driver. Called once from every entry point. */
export async function initCoreServices(): Promise<void> {
  installProcessLog()
  await setup()
}

// Re-export the boot state machine for the boot screen + `lucky init` CLI.
export {
  getBootState,
  onBootState,
  tryClaimCore,
  isCoreInitialised,
  awaitAllPhases,
  markBootRunning,
  markBootReady,
  markBootFailed,
  registerPhase,
  markPhaseRunning,
  markPhaseReady,
  markPhaseFailed,
} from './state.js'
export { healthFacts, type HealthFacts, type HostPhase } from './health.js'
