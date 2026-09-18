import type { AgentMode } from '@lucky/agents-core';
import { loadPermissionMode, writePermissionMode } from '@lucky/permissions-core';

/** Active agent mode — the process-wide value `setMode()` writes and
 *  `hydrateMode()` restores at boot. Persisted to permissions.json (CC
 *  settings.permissions.defaultMode parity) so a flip survives restart. Plan
 *  mode is owned by `/plan` + `exit_plan_mode` (not the shift+tab cycle); the
 *  cycle reaches the execution-permission modes (default → accept-edits →
 *  bypass-permissions). dsh owns the actual permission presets, so this is the
 *  surviving preference surface, not a per-turn gate. */
let mode: AgentMode = 'default';
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

const CYCLE: AgentMode[] = ['default', 'accept-edits', 'bypass-permissions'];

/** Restore the persisted mode at boot (after initPermissionStore ensures the
 *  file). CC reads settings.permissions.defaultMode at startup — parity. */
export function hydrateMode(): void {
  const persisted = loadPermissionMode();
  if (persisted !== mode) {
    mode = persisted;
    notify();
  }
}

export function cycleMode(): void {
  setMode(CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length]);
}

export function setMode(next: AgentMode): void {
  if (next === mode) return;
  writePermissionMode(next); // CC: persist mode on change
  mode = next;
  notify();
}

export function subscribeMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getModeSnapshot(): AgentMode {
  return mode;
}
