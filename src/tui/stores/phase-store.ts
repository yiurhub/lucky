import { useSyncExternalStore } from "react";
import type { AgentPhase } from "@/agents/state.js";

/** Coarse agent phase, held outside React so the streaming adapter can
 *  mutate it on the same tick a `phase` chunk arrives and the bottom
 *  status line re-renders without per-frame polling. Mirrors the boot
 *  store idiom in `utils/logger.ts`, but the snapshot is a primitive
 *  string — React's `Object.is` short-circuits no-op re-renders for
 *  free, so no cached-reference bookkeeping is needed. */
let phase: AgentPhase = "init";
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

/** Advance the phase; no-op (no notify) when it has not changed. */
export function setPhase(next: AgentPhase): void {
  if (next === phase) return;
  phase = next;
  notify();
}

/** Reset to the idle/default phase (start of a new turn). */
export function clearPhase(): void {
  setPhase("init");
}

export function subscribePhase(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Primitive snapshot — stable identity across renders unless `setPhase`
 *  advances, so `useSyncExternalStore` skips re-renders on its own. */
export function getPhaseSnapshot(): AgentPhase {
  return phase;
}

export function usePhase(): AgentPhase {
  return useSyncExternalStore(subscribePhase, getPhaseSnapshot);
}
