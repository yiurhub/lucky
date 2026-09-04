/**
 * Lucky-scheduler plugin — drives lucky's croner engine from the dsh side
 * as the session wake-up provider (D6). The engine (job files, locks,
 * catch-up, history) stays in lucky's scheduler module; this plugin owns
 * its lifecycle: on apply it boots the engine and installs the fire
 * callback, so a fired job is delivered to its session's live dsh agent
 * through the same mechanics dsh's own in-session schedule runtime uses —
 * followup when idle (queued turn, source kind "cron"), inject while busy.
 * Runs are recorded in the engine history and broadcast on the lucky bus
 * (`cron:triggered` / `cron:result` / `skill:suggest`) for the WS bridge.
 *
 * The engine module-level state lives in the lucky/dist copy both this
 * plugin and the API share, so `luckyScheduler.trigger()` (manual run)
 * executes through the same callback as a croner tick. No live dsh agent
 * for the job's session (host still settling, session never resumed) →
 * the run is recorded as failed, mirroring the old "no session to fire
 * into" outcome.
 */

import type { Context } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import z from '@deepseek-ai/schemastery';
import {
  appendCronRun,
  initCron,
  setCronCallback,
  stopAllCron,
  triggerCronNow,
  type CronJob,
  type CronRun,
} from 'lucky/dist/services/scheduler/cron.js';
import { dispatch, EVENTS } from 'lucky/dist/services/bootstrap/events.js';
import { checkSkillSuggest } from 'lucky/dist/services/scheduler/skill-suggest.js';
import createLogger from 'lucky/dist/utils/logger.js';

const log = createLogger('lucky-scheduler');

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** A lucky cron fire delivered into an agent's inbox. */
    cron: { kind: 'cron'; jobId: string };
  }
}

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-scheduler';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['agents'] as const;

/** Plugin configuration schema (no options — lucky's scheduler drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Fire one job into its session's live dsh agent (followup / inject). */
function deliver(agent: Agent, jobId: string, prompt: string): 'followup' | 'inject' {
  const message = createUserMessage({
    content: [{ type: 'text', text: prompt }],
    source: { kind: 'cron', jobId },
  });
  if (agent.status === 'running') {
    agent.inject(message);
    return 'inject';
  }
  agent.followup(message);
  return 'followup';
}

/** Scheduler service — the API route's manual-run path. */
class LuckySchedulerService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'luckyScheduler');
  }

  /** Fire a job now through the engine callback (croner-tick parity). */
  async trigger(jobId: string): Promise<string | null> {
    return triggerCronNow(jobId);
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Boots the
 * cron engine (load + schedule + catch-up) and installs the fire callback
 * once the engine settled, so delivery only ever targets live agents.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let disposed = false;
    const fire = async (job: CronJob): Promise<string> => {
      const start = Date.now();
      // Fire-time event — the WS bridge relays it so an open conversation
      // can render the cron-trigger artifact row while the run is in flight.
      dispatch(EVENTS.CRON_TRIGGERED, { sessionId: job.sessionId, jobId: job.id, jobName: job.name, triggeredAt: start });
      let result = '';
      let err: string | undefined;
      let ok = true;
      try {
        const agent = ctx.agents.get(job.sessionId as never) as Agent | undefined;
        if (!agent) {
          ok = false;
          err = `no live dsh agent for session "${job.sessionId}"`;
        } else {
          const path = deliver(agent, job.id, job.task);
          result = `[delivered via dsh ${path}]`;
        }
      } catch (e: any) {
        ok = false;
        err = e?.message ?? String(e);
      }
      const run: CronRun = { ts: start, durationMs: Date.now() - start, ok, error: err, result: ok ? result : undefined };
      await appendCronRun(job.id, run);
      dispatch(EVENTS.CRON_RESULT, {
        sessionId: job.sessionId,
        text: ok ? result : (err ?? ''),
        jobId: job.id,
        jobName: job.name,
        ok,
      });
      // SkillSuggestDetector parity: a successful run may have written
      // <workdir>/SKILL_SUGGEST.md — surface it as a skill-suggest artifact.
      if (ok) void checkSkillSuggest(job);
      return result;
    };
    void initCron().then(() => {
      if (disposed) {
        stopAllCron();
        return;
      }
      setCronCallback(fire);
      log.info('cron engine booted — fire callback installed');
    });
    new LuckySchedulerService(ctx);
    return () => {
      disposed = true;
      stopAllCron();
    };
  }, 'lucky-scheduler.apply()');
}
