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
}

export const DEFAULT_SESSION = "main";
export type AgentPhase = "init" | "routing" | "executing" | "reviewing" | "done";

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
  /** Accumulated across nodes, surfaced in API responses and TUI */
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
