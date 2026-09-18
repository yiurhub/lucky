export const DEFAULT_SESSION = 'main';

/** Agent mode (shift+tab or `/mode`). Aligned with Claude Code:
 *  - `default`     — run tools straight through.
 *  - `plan`        — read-only tools; the LLM produces a plan as its text
 *                    response and the user shifts back to `default` to execute.
 *  - `accept-edits`— file-write tools skip the inline diff preview (the
 *                    user wants to see the result not the "about to write"
 *                    diff). Same tool set as `default`, just skips the
 *                    preview overlay. (Claude Code parity.)
 *  - `bypass-permissions` — auto-approve every approval-gated tool call.
 *                    `ask` / `exit_plan_mode` are tool-internal interrupts,
 *                    not the approval gate, so they still pause —
 *                    bypass-immune, matching Claude Code. */
export type AgentMode = 'default' | 'plan' | 'accept-edits' | 'bypass-permissions';
