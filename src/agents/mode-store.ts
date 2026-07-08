import type { AgentMode } from "@/agents/state.js";

/** Active agent mode — held outside React so the agent graph and the
 *  TUI status bar both read the same value without polling. Cycle is
 *  default → plan → default (Claude Code parity — accept-edits and
 *  bypass-permissions are explicit picks, not cycle stops). The graph
 *  reads `getModeSnapshot()` per turn via `config.configurable.mode`,
 *  so a flip via `setMode()` takes effect on the very next callModel. */
let mode: AgentMode = "default";
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

const CYCLE: AgentMode[] = ["default", "plan"];

export function cycleMode(): void {
  setMode(CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length]);
}

export function setMode(next: AgentMode): void {
  if (next === mode) return;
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