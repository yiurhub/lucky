/** Agent/user-level `useCanUseTool` hook (CC parity).
 *  Plugins / runtime config / agent specs can register a single hook that
 *  decides allow/deny/ask for ANY tool call — overriding the matcher
 *  (`evaluateToolApproval`) and the built-in CC protocol (`PermissionRequest`
 *  command hooks). First non-undefined result wins; `undefined` falls through
 *  to the next hook (in registration order), then the default matcher.
 *  Use cases: an enterprise policy bundle that always denies `WebFetch`, an
 *  agent spec that always allows `Read` inside its sandbox, a dev-mode hook
 *  that auto-approves everything. */
import type { PermissionBehavior } from './types.js';
import { evaluateToolApproval } from './match.js';

export interface CanUseToolCtx {
  sessionId: string;
  agentName?: string;
  cwd?: string;
  signal?: AbortSignal;
}

export type CanUseToolHook = (
  toolName: string,
  args: Record<string, unknown>,
  ctx: CanUseToolCtx
) => PermissionBehavior | undefined | Promise<PermissionBehavior | undefined>;

const hooks: CanUseToolHook[] = [];

/** Register a hook. Returns an unregister function for cleanup. */
export function registerCanUseToolHook(hook: CanUseToolHook): () => void {
  hooks.push(hook);
  return () => {
    const i = hooks.indexOf(hook);
    if (i >= 0) hooks.splice(i, 1);
  };
}

/** Test-only / settings-panel inspection. */
export function listCanUseToolHooks(): readonly CanUseToolHook[] {
  return hooks;
}

/** Run every hook in order; return the first verdict that's not undefined.
 *  Falling through all hooks returns the matcher verdict so the built-in
 *  interactive approval flow still runs. */
export async function resolveCanUseTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: CanUseToolCtx
): Promise<{ behavior: PermissionBehavior; reason?: string; via: 'hook' | 'matcher' }> {
  for (const hook of hooks) {
    try {
      const v = await hook(toolName, args, ctx);
      if (v === 'allow' || v === 'deny' || v === 'ask') return { behavior: v, via: 'hook' };
    } catch {
      /* swallow — never block on a misbehaving hook */
    }
  }
  const v = evaluateToolApproval(toolName, args);
  if (v.verdict === 'allow') return { behavior: 'allow', via: 'matcher' };
  if (v.verdict === 'deny') return { behavior: 'deny', reason: v.reason, via: 'matcher' };
  return { behavior: 'ask', reason: v.reason, via: 'matcher' };
}
