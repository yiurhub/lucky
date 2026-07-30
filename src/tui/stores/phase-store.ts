import { useSyncExternalStore } from "react";
import type { AgentPhase } from "@/agents/core/state.js";

/** Coarse agent phase, held outside React so the streaming adapter can
 *  mutate it on the same tick a `phase` chunk arrives and the bottom
 *  status line re-renders without per-frame polling. Mirrors the boot
 *  store idiom in `utils/logger.ts`, but the snapshot is a primitive
 *  string — React's `Object.is` short-circuits no-op re-renders for
 *  free, so no cached-reference bookkeeping is needed. */
let phase: AgentPhase = "init";
/** Compaction progress in [0, 1]. Backend emits `progress` chunks during
 *  the LLM summary call; PhaseLoader feeds the value into CC's
 *  ProgressBar component verbatim. Defaults to 0 so the bar shows empty
 *  before the first chunk lands. */
let progress = 0;
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

/** Advance the phase; no-op (no notify) when it has not changed. */
export function setPhase(next: AgentPhase): void {
  if (next === phase) return;
  phase = next;
  if (next !== "compacting") progress = 0;  // reset on phase change
  notify();
}

/** Update the compaction progress ratio (0..1). No-op if unchanged. */
export function setProgress(ratio: number): void {
  const clamped = Math.min(1, Math.max(0, ratio));
  if (clamped === progress) return;
  progress = clamped;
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
 *  advances, so `useSyncExternalStore` skips re-renders on its own.
 *  Tuple is intentional: phase + progress atomically so React batches
 *  both updates in a single render pass. The snapshot is cached and
 *  reused when neither field has changed — returning a fresh `[…]`
 *  literal on every call would trip React's `getSnapshot should be
 *  cached` guard (and the resulting infinite loop shows up in
 *  `react-reconciler` as "Maximum update depth exceeded"). */
let cachedSnapshot: readonly [AgentPhase, number] = [phase, progress];
export function getPhaseSnapshot(): readonly [AgentPhase, number] {
  if (cachedSnapshot[0] === phase && cachedSnapshot[1] === progress) {
    return cachedSnapshot;
  }
  cachedSnapshot = [phase, progress];
  return cachedSnapshot;
}

export function usePhase(): readonly [AgentPhase, number] {
  return useSyncExternalStore(subscribePhase, getPhaseSnapshot);
}
