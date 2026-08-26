/** canUseTool hook — the single decision point every interactive tool call
 *  routes through (CC `canUseTool` parity). Resolution order:
 *    2. In-process `useCanUseTool` hooks (settings/agent-spec level)
 *    3. Built-in matcher (`evaluateToolApproval`)
 *  P3 ships the full chain; future P work can add telemetry / audit. */
import { resolveCanUseTool } from '../../utils/permissions/use-can-use-tool.js';
import {
  type PermissionUpdate,
  type PermissionUpdateDestination,
  type PermissionBehavior,
} from '../../utils/permissions/index.js';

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
  via: 'use-can-use-tool' | 'matcher';
  /** Optional rule updates a permission hook asked us to write. Applied
   *  automatically when present; caller doesn't need to. */
  updates?: Array<{
    type: 'addRules' | 'removeRules';
    destination: string;
    rules: Array<{ toolName: string; ruleContent?: string }>;
    behavior: 'allow' | 'deny' | 'ask';
  }>;
}

export async function canUseTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: CanUseToolCtx
): Promise<CanUseToolDecision> {
  const v = await resolveCanUseTool(toolName, args, {
    sessionId: ctx.sessionId,
    agentName: ctx.agentName,
    cwd: ctx.cwd,
    signal: ctx.signal,
  });
  return { behavior: v.behavior, reason: v.reason, via: v.via === 'hook' ? 'use-can-use-tool' : 'matcher' };
}

export { type PermissionUpdateDestination };
export {
  registerCanUseToolHook,
  listCanUseToolHooks,
  type CanUseToolHook,
} from '../../utils/permissions/use-can-use-tool.js';
