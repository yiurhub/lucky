import { useSyncExternalStore } from "react";

/** Split-pane state — the monitor pane is a passive view of another
 *  agent's status + pending commands. Toggle on with Ctrl+\ or
 *  `/watch <name>`; clear with `/unwatch`. The actual agent loop runs
 *  in the same LangGraph graph — this is purely a UI overlay. Uses the
 *  external-store idiom shared by mode-store / phase-store so the
 *  useInput Ctrl+\ handler can mutate without React re-renders elsewhere. */
let monitor: string | null = null;
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const l of listeners) l();
};

export function watch(name: string): void {
  if (name === monitor) return;
  monitor = name;
  notify();
}

export function unwatch(): void {
  if (monitor === null) return;
  monitor = null;
  notify();
}

export function toggleWatch(): void {
  monitor = monitor === null ? "" : null; // "" = open monitor, awaiting /watch
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function getSnapshot(): string | null { return monitor; }

export function useMonitorAgent(): string | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}