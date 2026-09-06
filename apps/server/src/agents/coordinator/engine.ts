/** Stub of the removed QueryEngine singleton. The native driver lives in
 *  `src/dsh/loop.ts` (ctx.agents + followup); interaction.ts's legacy
 *  `driveResume` funnel still imports this — with no engine there is nothing
 *  to resume through: a dsh-card verdict reaches the loop directly through
 *  the approval waterfall. R2's router rewrite retires this module. */
import logger from '@/utils/logger.js';

const log = logger('engine-stub');

export async function ensureEngine(): Promise<{
  resume: (sid: string, opts: Record<string, unknown>) => Promise<string | AsyncGenerator<unknown>>;
}> {
  return {
    resume: async (sid) => {
      log.warn({ sid }, 'engine.resume is retired — turns run natively; verdicts ride the approval waterfall');
      return '' as string | AsyncGenerator<unknown>;
    },
  };
}
