/**
 * Lucky-permissions plugin — the lucky rule engine (the deny layer of
 * ~/.lucky/permissions.json) composed as an extra answerer at the FRONT of
 * the dsh approval waterfall. Rules may only TIGHTEN: a deny rule rejects the
 * request before any interactive answerer; everything else — allow-rule hits
 * included — falls through via next() to the dsh-native answerers (web
 * approval card / escalation prompt / OS provider), so the grant authority
 * stays with dsh's preset and policy layer. Allow rules are claimed by the
 * lucky chat driver's own answerer, which owns ONLY the turns lucky drives —
 * a dsh-window conversation keeps its native card. Permission modes are dsh's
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
function argsFor(
  agent: { session: { snapshotEvents: () => readonly unknown[] } },
  callId: string
): Record<string, unknown> {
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
 * Plugin apply — registers the rule answerer PREPENDED to the waterfall as a
 * pure risk gate: a deny rule claims the request (fail-closed), every other
 * outcome delegates to the native waterfall. Allow rules never claim —
 * granting is dsh's decision alone.
 */
export function apply(ctx: Context): void {
  ctx.on(
    'approval/request',
    async (req, next) => {
      const args = req.callId ? argsFor(req.agent, req.callId) : {};
      if (matchPermissionPattern(req.toolName, args)?.behavior === 'deny') return 'rejected';
      return next();
    },
    { prepend: true }
  );
}
