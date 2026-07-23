/** canUseTool hook — the single decision point every interactive tool call
 *  routes through (CC `canUseTool` parity). Resolution order:
 *    1. Plugin bus `PermissionRequest` command hooks (highest priority; first
 *       hook to emit a verdict wins — exactly like CC)
 *    2. In-process `useCanUseTool` hooks (settings/agent-spec level)
 *    3. Built-in matcher (`evaluateToolApproval`)
 *  P3 ships the full chain; future P work can add telemetry / audit. */
import { hasHooks, runHooks } from "@/services/plugins/hooks.js";
import { resolveCanUseTool } from "../../utils/permissions/use-can-use-tool.js";
import { applyPermissionUpdates, type PermissionUpdate, type PermissionUpdateDestination, type PermissionBehavior } from "../../utils/permissions/index.js";

export interface CanUseToolCtx {
  sessionId: string;
  agentName?: string;
  signal?: AbortSignal;
  cwd?: string;
  /** Mutable suggestions (e.g. "make this rule ask-only"); the matcher does
   *  not read this today; future hooks may. */
  suggestions?: PermissionUpdate[];
}

export interface CanUseToolDecision {
  behavior: PermissionBehavior;
  reason?: string;
  via: "plugin-hook" | "use-can-use-tool" | "matcher";
  /** Optional rule updates the plugin hook asked us to write. Applied
   *  automatically when present; caller doesn't need to. */
  updates?: Array<{ type: "addRules" | "removeRules"; destination: string; rules: Array<{ toolName: string; ruleContent?: string }>; behavior: "allow" | "deny" | "ask" }>;
}

export async function canUseTool(toolName: string, args: Record<string, unknown>, ctx: CanUseToolCtx): Promise<CanUseToolDecision> {
  // 1. Plugin bus — runs OUTSIDE the in-process registry so it survives
  //    across hot-reload and can be configured by plugin.yaml.
  if (hasHooks("PermissionRequest")) {
    const r = await runHooks({ sessionId: ctx.sessionId, event: "PermissionRequest", toolName, toolInput: args });
    if (r.permissionDecision) {
      const upd = r.permissionDecision.updates;
      if (upd && upd.length) applyPermissionUpdates(upd as PermissionUpdate[]);
      return { behavior: r.permissionDecision.behavior, reason: r.permissionDecision.reason, via: "plugin-hook", updates: upd };
    }
  }

  // 2 + 3. In-process hook chain, fallback to matcher.
  const v = await resolveCanUseTool(toolName, args, { sessionId: ctx.sessionId, agentName: ctx.agentName, cwd: ctx.cwd, signal: ctx.signal });
  return { behavior: v.behavior, reason: v.reason, via: v.via === "hook" ? "use-can-use-tool" : "matcher" };
}

export { type PermissionUpdateDestination };
export { registerCanUseToolHook, listCanUseToolHooks, type CanUseToolHook } from "../../utils/permissions/use-can-use-tool.js";