/** Shared backend bootstrap. `initCoreServices` is now a thin facade over
 *  `entrypoints/setup.ts` so the old import path keeps working — both
 *  `src/index.ts` (TUI/CLI) and `src/api/server.ts` (HTTP API) still call
 *  `initCoreServices()` and get the same bring-up. New code should import
 *  `setup` from `@/entrypoints/setup.js` directly. */

import { setup } from "@/entrypoints/setup.js";
import { getBootState, onBootState, tryClaimCore, isCoreInitialised, awaitAllPhases } from "./bootstrap/state.js";
import { installProcessLog, startup } from "@/utils/logger.js";

/** Backward-compat entry. Both the TUI entry (`src/index.ts`) and the
 *  HTTP entry (`src/api/server.ts`) call this; the body delegates to
 *  `entrypoints/setup.ts` which is the canonical CC `entrypoints/setup.ts`
 *  equivalent. */
export async function initCoreServices(): Promise<void> {
  installProcessLog();
  startup.banner("starting up");
  await setup();
}

// Re-export the boot state machine for the boot screen + `lucky init` CLI.
export {
  getBootState, onBootState, tryClaimCore, isCoreInitialised, awaitAllPhases,
  markBootRunning, markBootReady, markBootFailed,
  registerPhase, markPhaseRunning, markPhaseReady, markPhaseFailed,
} from "./bootstrap/state.js";