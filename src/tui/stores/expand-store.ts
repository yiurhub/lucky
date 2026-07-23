import { useSyncExternalStore } from "react";

// ctrl+o global toggle. When on, tool-output lines (bash, errors) unfold past
// their 3-line fold and search summaries list every match — the role CC's
// transcript/verbose mode + ExpandShellOutputContext fill. A single global
// store (lucky's thread has no per-card focus), flipped by ctrl+o in the REPL.

let expanded = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function subscribeExpand(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getExpandSnapshot(): boolean {
  return expanded;
}

export function toggleExpandShellOutput(): void {
  expanded = !expanded;
  emit();
}

export function useExpandShellOutput(): boolean {
  return useSyncExternalStore(subscribeExpand, getExpandSnapshot, getExpandSnapshot);
}
