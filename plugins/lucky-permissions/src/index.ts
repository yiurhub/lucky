/**
 * Lucky-permissions plugin — the lucky rule engine (the allow/deny layers of
 * ~/.lucky/permissions.json) composed as an extra answerer at the FRONT of
 * the dsh approval waterfall (risk gate): a deny rule rejects the request, an
 * allow rule grants it, anything else falls through to the dsh-native
 * answerers (web approval card / OS provider). Permission modes are dsh's
 * native presets — this plugin carries no preset vocabulary of its own.
 */

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-user-approval';
import { matchPermissionPattern } from 'lucky/dist/utils/permissions/index.js';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-permissions';

/** Recover the raw tool arguments for a call from the session log — the
 *  approval request carries only toolName/callId, but content rules (e.g. a
 *  bash command prefix) need the arguments to match. */
function argsFor(agent: { session: { snapshotEvents: () => readonly unknown[] } }, callId: string): Record<string, unknown> {
  try {
    const events = agent.session.snapshotEvents() as Array<{
      type: string;
      data?: { callId?: string; arguments?: string };
    }>;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.type === 'tool/call' && e.data?.callId === callId) {
        return JSON.parse(e.data.arguments ?? '{}') as Record<string, unknown>;
      }
    }
  } catch {
    /* unparsable args — tool-level rules still gate */
  }
  return {};
}

/**
 * Plugin apply — registers the rule answerer PREPENDED to the waterfall so a
 * rule hit claims the request before any interactive answerer can.
 */
export function apply(ctx: Context): void {
  ctx.on(
    'approval/request',
    async (req, next) => {
      const args = req.callId ? argsFor(req.agent, req.callId) : {};
      const m = matchPermissionPattern(req.toolName, args);
      if (m?.behavior === 'deny') return 'rejected';
      if (m?.behavior === 'allow') return 'allowed-once';
      return next();
    },
    { prepend: true }
  );
}
