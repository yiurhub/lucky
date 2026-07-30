import { useSyncExternalStore } from "react";
import type { AgentMode } from "@/agents/core/state.js";
import {
  cycleMode as cycleAgentsMode,
  getModeSnapshot as getMode,
  setMode as setAgentsMode,
  subscribeMode,
} from "@/agents/core/mode-store.js";

// Mode state lives in src/agents/mode-store.ts so tools.ts (agents
// layer) can mutate it via setMode(). The TUI only owns the React
// binding — the snapshot primitive is shared with the agent layer.

/** Advance to the next mode in the default → plan → default cycle. */
export function cycleMode(): void { cycleAgentsMode(); }

/** Set the mode directly; no-op when unchanged. */
export function setMode(next: AgentMode): void { setAgentsMode(next); }

export function getModeSnapshot(): AgentMode {
  return getMode();
}

export function useMode(): AgentMode {
  return useSyncExternalStore(subscribeMode, getMode, getMode);
}