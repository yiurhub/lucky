import { useSyncExternalStore } from "react";

/** Turn-completion signal for the StatusBar usage readout. The streaming
 *  adapter bumps this counter when an assistant turn finishes; the StatusBar
 *  subscribes and re-fetches `computeSessionStats` (the source of truth) —
 *  live cost / context-fill per turn, with no HTTP polling and no duplicated
 *  token accumulation. Mirrors the phase-store mutable-store idiom. */
let version = 0;
const listeners = new Set<() => void>();

export function bumpUsage(): void {
  version++;
  for (const l of listeners) l();
}

function subscribeUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getUsageSnapshot(): number {
  return version;
}

export function useUsageVersion(): number {
  return useSyncExternalStore(subscribeUsage, getUsageSnapshot, getUsageSnapshot);
}
