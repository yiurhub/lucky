/**
 * Lucky-permissions plugin — bridges lucky's CC-parity permission mode
 * (default / plan / accept-edits / bypass-permissions, single-sourced in
 * lucky's mode-store) onto the dsh approval seam.
 *
 * Mounted as an `approval/request` waterfall ANSWERER, not a policy switch:
 * the seam's policy vocabulary is `ask` | `never`, and `never` auto-REJECTS
 * every ask before answerers run — an auto-allow (bypass) cannot be
 * expressed as a policy, so the per-request answerer is the correct mount.
 * The policy itself stays `ask` so unanswered requests still reach the
 * composed answerers (e.g. the web UI human prompt) and fail closed.
 *
 * Per-request pre-decision from the live mode (lucky's mode-store stays the
 * single source of truth — read per ask, so a flip in lucky takes effect on
 * the next request, no restart):
 *
 * - bypass-permissions → every ask resolves `allowed-once`
 * - accept-edits       → edit-class tools resolve `allowed-once`; the rest
 *                        delegate via `next()`
 * - plan               → non-read-only tools resolve `rejected` (plan mode
 *                        is read-only); read-only asks delegate
 * - default            → always delegates (`next()`)
 */

import type { Context } from "@deepseek-ai/cordis";
import type { ApprovalOutcome } from "@deepseek-ai/dsh-user-approval";
import z from "@deepseek-ai/schemastery";
import { getModeSnapshot } from "../../../src/agents/core/mode-store.js";
import { toolMeta } from "../../../src/agents/core/tool-registry.js";

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = "@lucky/dsh-permissions";

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ["approval"] as const;

/** Plugin configuration schema (no options — the mode store drives behavior). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Edit-class tool names without a lucky ToolMeta entry (the dsh-native
 *  editors) — accept-edits auto-allows these alongside lucky tools that
 *  declare `mutates: true`. */
const EDIT_CLASS = new Set(["edit", "write", "str_replace_editor"]);

/** Mode-driven pre-decision for one ask. `undefined` = no opinion — delegate
 *  to the next answerer in the chain. */
function preDecide(toolName: string): ApprovalOutcome | undefined {
  const meta = toolMeta[toolName];
  switch (getModeSnapshot()) {
    case "bypass-permissions":
      return "allowed-once";
    case "accept-edits":
      return meta?.mutates || EDIT_CLASS.has(toolName) ? "allowed-once" : undefined;
    case "plan":
      return meta?.readOnly ? undefined : "rejected";
    default:
      return undefined;
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Registers the
 * mode-aware answerer on the `approval/request` waterfall.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    return ctx.on("approval/request", async (req, next) => {
      return preDecide(req.toolName) ?? await next();
    });
  }, "lucky-permissions.apply()");
}
