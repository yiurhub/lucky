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

/** Picker selection handed back to an awaiting command (CC `/model` pattern:
 *  the picker renders, then the command confirms with the chosen value). */
export interface PickerResult {
  modelId: string;
  display: string;
  /** Effort only when the user toggled it in the picker (CC ModelPicker). */
  effort?: string;
}

let pendingResult: { resolve: (r: PickerResult | null) => void } | null = null;

export function openPicker(kind: PickerKind): void {
  if (open === kind) return;
  open = kind;
  notify();
}

/** Open a picker and await its selection; resolves null on cancel. Only the
 *  `/model` command uses this today — other pickers close silently. */
export function openPickerForResult(kind: PickerKind): Promise<PickerResult | null> {
  openPicker(kind);
  return new Promise((resolve) => { pendingResult = { resolve }; });
}

/** Commit a picker selection back to the awaiting command, then close. */
export function closePickerWith(result: PickerResult | null): void {
  const p = pendingResult;
  pendingResult = null;
  closePicker();
  p?.resolve(result);
}

export function closePicker(): void {
  const p = pendingResult;
  pendingResult = null;
  if (open === null) { p?.resolve(null); return; }
  open = null;
  notify();
  p?.resolve(null);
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
