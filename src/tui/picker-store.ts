import { useSyncExternalStore } from "react";

/** Picker kind currently open above the chat, or null. Held outside React so
 *  the command handler can open one synchronously and the App component sees
 *  the change without per-frame polling. Same external-store idiom as
 *  mode-store: a primitive so `Object.is` short-circuits no-op re-renders. */
export type PickerKind =
  | "model" | "mode" | "tasks" | "agents"
  | "plugin" | "cron" | "persona" | "memory" | "skill"
  | "usage" | "stats" | "permissions";

let open: PickerKind | null = null;
const listeners = new Set<() => void>();
const notify = (): void => { for (const l of listeners) l(); };

export function openPicker(kind: PickerKind): void {
  if (open === kind) return;
  open = kind;
  notify();
}

export function closePicker(): void {
  if (open === null) return;
  open = null;
  notify();
}

export function subscribePicker(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getOpenPicker(): PickerKind | null { return open; }

export function useOpenPicker(): PickerKind | null {
  return useSyncExternalStore(subscribePicker, getOpenPicker);
}

// Convenience functions for usage/stats (mapped to picker system)
export function setUsageOpen(value: boolean): void {
  open = value ? "usage" : null;
  notify();
}

export function setStatsOpen(value: boolean): void {
  open = value ? "stats" : null;
  notify();
}
