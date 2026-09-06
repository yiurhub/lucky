import type { AgentMode } from './state.js';
import { loadPermissionMode, writePermissionMode } from '@/utils/permissions/index.js';

/** Active agent mode — held outside React so the agent graph and the TUI
 *  status bar read the same value without polling. Persisted to
 *  permissions.json (CC settings.permissions.defaultMode parity): a flip via
 *  setMode survives restart, and hydrateMode() restores it at boot. Plan mode
 *  is owned by `/plan` + `exit_plan_mode` (not the shift+tab cycle); the
 *  cycle reaches the execution-permission modes (default → accept-edits →
 *  bypass-permissions). The graph reads getModeSnapshot() per turn, so a flip
 *  takes effect on the next callModel. */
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
