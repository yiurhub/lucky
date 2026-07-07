import { useSyncExternalStore } from "react";
import type { AgentMode } from "@/agents/state.js";

/** Active agent mode, held outside React so shift+tab can mutate it from a
 *  useInput handler and the status bar + adapter read the latest value
 *  without per-frame polling. Same external-store idiom as `phase-store`;
 *  the snapshot is a primitive string so `Object.is` short-circuits no-op
 *  re-renders. The adapter reads `getModeSnapshot()` when building each
 *  invoke() call, so a flip after a plan approval takes effect on the very
 *  next (execution) turn. */
let mode: AgentMode = "default";
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

const CYCLE: AgentMode[] = ["default", "plan"];

/** Advance to the next mode in the default → plan → default cycle. */
export function cycleMode(): void {
  setMode(CYCLE[(CYCLE.indexOf(mode) + 1) % CYCLE.length]);
}

/** Set the mode directly; no-op (no notify) when unchanged. */
export function setMode(next: AgentMode): void {
  if (next === mode) return;
  mode = next;
  notify();
}

export function subscribeMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getModeSnapshot(): AgentMode {
  return mode;
}

export function useMode(): AgentMode {
  return useSyncExternalStore(subscribeMode, getModeSnapshot);
}
