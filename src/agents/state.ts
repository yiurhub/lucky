import { Annotation, messagesStateReducer } from "@langchain/langgraph";
import type { BaseMessage } from "@langchain/core/messages";

export interface ToolApproval {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: "low" | "medium" | "high";
  reason: string;
}

/** Set by caller to trigger subgraph execution via routeIntent. */
export interface TaskContext {
  type: "task" | "cron";
  taskId: string;
  name: string;
  description: string;
  createdAt: number;
}

export interface GraphError {
  node: string;
  message: string;
  timestamp: number;
  /** Optional structured classifier — e.g. `"moderation"` for
   *  provider-side content-policy rejections, `"context_overflow"`
   *  for window-full errors, `"circuit_breaker_open"` for fallback
   *  failures. The frontend can branch on this without parsing the
   *  human-readable `message`. */
  code?: string;
}

export const DEFAULT_SESSION = "main";
export type AgentPhase = "init" | "routing" | "executing" | "reviewing" | "done";

/** Agent mode (shift+tab). `default` = run tools straight through;
 *  `plan` = read-only, present a plan and require approval via `ask`. */
export type AgentMode = "default" | "plan";

/** Option labels the plan-mode `ask` prompt offers. Single source for the
 *  cross-layer contract: `runMessage` tells the LLM these exact strings, and
 *  the TUI's ToolCallCard matches on them to flip the mode — any drift would
 *  silently break plan approval. */
export const PLAN_APPROVE = "Approve and execute";
export const PLAN_REJECT = "Reject";

export const AgentState = Annotation.Root({
  // ── conversation ──
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  }),

  // ── identity ──
  sessionId: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "",
  }),
  personaId: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "lucky",
  }),

  // ── flow control ──
  /** Drives routing + external status display */
  phase: Annotation<AgentPhase>({
    reducer: (_prev, next) => next,
    default: () => "init",
  }),
  /** When set, routeIntent redirects to taskExecutor subgraph */
  taskContext: Annotation<TaskContext | null>({
    reducer: (_prev, next) => next,
    default: () => null,
  }),
  /** Populated by callModel when tool calls need approval; consumed by afterCallModel routing */
  pendingApprovals: Annotation<ToolApproval[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),

  // ── diagnostics ──
  /** Errors accumulated within the current turn. Stale entries from
   *  prior turns are cleared at the start of each turn via
   *  `new Overwrite([])` from initSession — the framework-native reset
   *  keeps the reducer a plain accumulator. */
  errors: Annotation<GraphError[]>({
    reducer: (prev, next) => [...(prev ?? []), ...(next ?? [])],
    default: () => [],
  }),

  // ── extensible context ──
  /** Set by reviewOutput (compaction notes), read by finalize */
  metadata: Annotation<Record<string, unknown>>({
    reducer: (prev, next) => ({ ...(prev ?? {}), ...(next ?? {}) }),
    default: () => ({}),
  }),
});

export type AgentStateType = typeof AgentState.State;
