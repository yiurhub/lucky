export interface ToolApproval {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high';
  reason: string;
  /** Precomputed unified diff for mutating file tools (write/update/edit_persona).
   *  Built once at approval assembly so both the TUI and the live2d approval
   *  window render the same preview without either client reading the workspace. */
  diff?: string;
  /** Whether the "don't ask again" (persist-allow) option is offered. CC parity
   *  with `shouldShowAlwaysAllowOptions()` — a tool suppresses it via ToolMeta. */
  canAlwaysAllow?: boolean;
}

/** Reserved for caller-driven task routing. Currently unused — the loop always
 *  runs callModel; the old routeIntent → taskExecutor/cronExecutor branches were
 *  removed with the StateGraph. Kept so checkpoint channel_values stay
 *  shape-compatible across restarts. */
export interface TaskContext {
  type: 'task' | 'cron';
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

export const DEFAULT_SESSION = 'main';
export type AgentPhase = 'init' | 'routing' | 'executing' | 'reviewing' | 'compacting' | 'done';

/** Agent mode (shift+tab or `/mode`). Aligned with Claude Code:
 *  - `default`     — run tools straight through.
 *  - `plan`        — read-only tools; the LLM produces a plan as its text
 *                    response and the user shifts back to `default` to execute.
 *  - `accept-edits`— file-write tools skip the inline diff preview (the
 *                    user wants to see the result not the "about to write"
 *                    diff). Same tool set as `default`, just skips the
 *                    preview overlay. (Claude Code parity.)
 *  - `bypass-permissions` — auto-approve every approval-gated tool call
 *                    (the loop's partitionByMode short-circuits to allow).
 *                    `ask` / `exit_plan_mode` are tool-internal interrupts,
 *                    not the approval gate, so they still pause —
 *                    bypass-immune, matching Claude Code. */
export type AgentMode = 'default' | 'plan' | 'accept-edits' | 'bypass-permissions';
