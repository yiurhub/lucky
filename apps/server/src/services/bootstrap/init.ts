/** One-time init (CC `entrypoints/init.ts` parity). Called by `lucky init`
 *  and the first-run path of `initCoreServices`. Runs the synchronous
 *  bring-up steps — config, permissions store, mode hydrate — then returns.
 *  The default agent ("main") / default session / default persona are
 *  NOT created here; `setup()` registers main + creates the "main" session
 *  at boot, and `getPersona("lucky")` self-seeds the persona file.
 *  This avoids any disk write on process start when the user has nothing
 *  yet — a fresh install can boot without ever touching `~/.lucky/sessions/`
 *  or `~/.lucky/characters/`. User-defined agents from
 *  `~/.lucky/agents/<name>.json` are also lazy: they're reattached into the
 *  in-memory registry on the first `GET /agents` list (the route scans the
 *  dir and registers any def not already live), so a fresh boot still shows
 *  the saved agents without a boot-time scan. */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { getLuckyDir, loadConfig, loadDotenv } from '@/config/index.js';
import { initPermissionStore } from '@/utils/permissions/index.js';
import { hydrateMode } from '@/agents/core/mode-store.js';
import { markLoaded } from '@/services/bootstrap/agent-store.js';
import { tryClaimCore } from '@/services/bootstrap/state.js';

/** One-time layout migration: `~/.lucky/workspaces/` is gone — skills and
 *  the native memory notes each move up one level. Runs before anything
 *  reads those dirs; throws on a blocked move (target occupied) so a
 *  migration problem never boots half-migrated. */
function migrateLegacyWorkspaces(): void {
  const root = join(getLuckyDir(), 'workspaces');
  if (!existsSync(root)) return;
  for (const name of ['skills', 'memory']) {
    const from = join(root, name);
    if (existsSync(from)) renameSync(from, join(getLuckyDir(), name));
  }
  rmSync(root, { recursive: true, force: true });
}

/** Sync one-time warm-up. Idempotent via the state-machine latch; safe to
 *  call from CLI and HTTP entry paths alike. Returns true on the first run,
 *  false when another entry point already completed init. */
export async function initOnce(): Promise<boolean> {
  if (!tryClaimCore()) return false;
  // 1. Config — load ~/.lucky/.env (no override of real shell env) BEFORE
  //    loadConfig so `${VAR}` references expand; then ensure ~/.lucky/ exists
  //    and seed default config.json.
  loadDotenv();
  loadConfig();
  // 1b. Legacy layout — collapse ~/.lucky/workspaces/ into ~/.lucky/.
  migrateLegacyWorkspaces();
  // 1c. Permission store — separate ~/.lucky/permissions.json so runtime-added
  //     "don't ask again" rules never pollute config.json.
  initPermissionStore();
  hydrateMode();
  // Persisted agent defs are pre-registered at boot by `setup()`'s
  // `loadPersistedAgents()` (so the TUI/HTTP both list saved agents at
  // start); GET /agents keeps a same idempotent reattach as a fallback.
  // markLoaded flips the gate that says "init is done" so async waiters
  // can proceed.
  markLoaded();
  return true;
}

/** CLI-friendly one-shot: run initOnce and block until all phases settle.
 *  Returns 0 on success, 1 on failure so the CLI can pass it through to
 *  `process.exit()`. */
export async function initAndWait(): Promise<number> {
  await initOnce();
  const { awaitAllPhases, getBootState } = await import('@/services/bootstrap/state.js');
  await awaitAllPhases();
  const state = getBootState();
  if (state.status === 'failed') return 1;
  return 0;
}
