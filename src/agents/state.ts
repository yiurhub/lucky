import { Annotation, messagesStateReducer } from "@langchain/langgraph";
import type { BaseMessage } from "@langchain/core/messages";

export interface ToolApproval {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: "low" | "medium" | "high";
  reason: string;
  /** Precomputed unified diff for mutating file tools (write/update/edit_persona).
   *  Built once at approval assembly so both the TUI and the live2d approval
   *  window render the same preview without either client reading the workspace. */
  diff?: string;
  /** Whether the "don't ask again" (persist-allow) option is offered. CC parity
   *  with `shouldShowAlwaysAllowOptions()` — a tool suppresses it via ToolMeta. */
  canAlwaysAllow?: boolean;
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
export type AgentPhase = "init" | "routing" | "executing" | "reviewing" | "compacting" | "done";

/** Agent mode (shift+tab or `/mode`). Aligned with Claude Code:
 *  - `default`     — run tools straight through.
 *  - `plan`        — read-only tools; the LLM produces a plan as its text
 *                    response and the user shifts back to `default` to execute.
 *  - `accept-edits`— file-write tools skip the inline diff preview (the
 *                    user wants to see the result not the "about to write"
 *                    diff). Same tool set as `default`, just skips the
 *                    preview overlay. (Claude Code parity.)
 *  - `bypass-permissions` — auto-approve every approval-gated tool call
 *                    (approveTool short-circuits to allow). Entered via
 *                    `--dangerously-skip-permissions` at launch or via
 *                    `/mode`. `ask` / `exit_plan_mode` are tool-internal
 *                    interrupts, not the approval gate, so they still
 *                    pause — bypass-immune, matching Claude Code.
 *  No fake `ask` approval flow in any mode — read-only is the only gate. */
export type AgentMode = "default" | "plan" | "accept-edits" | "bypass-permissions";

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
  /** Populated by callModel when a tool declares
   *  `interactive: ToolApproval`; consumed by afterCallModel routing. */
  pendingApprovals: Annotation<ToolApproval[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  /** Current sub-agent nesting depth. 0 at the top-level invoke, +1 each
   *  time a `subagent` tool spawns a nested sub-agent. Recursion is bounded
   *  by registry cycle detection (wouldCreateCycle) rather than a fixed
   *  cap; the nested-task loop itself is capped at 20 turns per spawn.
   *  Used to label messages with their depth so the TUI can indent
   *  sub-agent output under the parent tool card. */
  subagentDepth: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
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
