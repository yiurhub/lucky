/** Per-startup setup (CC `entrypoints/setup.ts` parity). Runs the
 *  one-time init (config + permissions + session + persona + agents),
 *  then fires the seven async hot-load phases and wires the scheduler.
 *  Both TUI entry (`src/index.ts`) and HTTP entry (`src/api/server.ts`)
 *  call `setup()` so neither has to know the order of phases. */
import { initOnce } from './init.js';
import { initDefaultLive2DModel } from '@/services/live2d/live2d.js';
import { initKnowledge } from '@/services/memory/knowledge.js';
import { initDefaultSkills } from '@/services/skills/skill.js';
import { loadExternalMcpTools } from '@/services/mcp/index.js';
import { initAgent } from '@/agents/index.js';
import { initCron, setCronCallback, appendCronRun } from '@/services/scheduler/cron.js';
import { checkSkillSuggest } from '@/services/scheduler/skill-suggest.js';
import { dispatch, EVENTS } from '@/services/bootstrap/events.js';
import { createSession } from '@/services/session/sessions.js';
import { loadProjectContext } from '@/agents/core/project-context.js';
import logger from '@/utils/logger.js';
import {
  registerPhase,
  markPhaseRunning,
  markPhaseReady,
  markPhaseFailed,
  markBootRunning,
  markBootReady,
  markBootFailed,
  onBootState,
  getBootState,
} from '@/services/bootstrap/state.js';
import { invoke, registerAgent } from '@/agents/index.js';

const log = logger('scheduler');

/** Async hot-load phase. Each phase runs fire-and-forget after registration
 *  so the HTTP listener can bind before any of them settle — Hermes loads
 *  MCP/skills/memory the same way (background, never blocking boot). */
type PhaseFn = () => Promise<unknown> | void;
const seq =
  (...fns: PhaseFn[]): PhaseFn =>
  () =>
    fns.reduce<Promise<unknown>>((p, fn) => p.then(() => fn()), Promise.resolve());

/** Boot the process: register every phase synchronously, fire them all
 *  asynchronously, register scheduler callbacks, then return immediately.
 *  The HTTP listener can bind before any phase settles — Hermes parity. */
export async function setup(): Promise<void> {
  markBootRunning();
  await initOnce();

  // Ensure the default "main" session exists so both TUI and HTTP entry
  // points have one immediately. Idempotent — no-op if already on disk.
  await createSession('main');

  // Register the default "main" agent in the in-memory registry so
  // listAgents() always includes it — the `<team>` roster, peer dispatch
  // (@main) and GET /agents all read from the registry. Pure in-memory
  // Map set; no disk write, no agent-store roundtrip. Idempotent.
  registerAgent({
    name: 'main',
    sessionId: 'main',
    description: "user's primary session",
    status: 'idle',
  });

  // Reattach persisted agent defs (~/.lucky/agents/*.json) into the in-memory
  // registry at boot so the TUI and HTTP both list the user's saved agents
  // immediately (previously only GET /agents reattached them, so the TUI
  // showed just "main"). Read-only scan; `registerAgent` recomputes the
  // runtime fields. Idempotent — skips names already registered.
  await loadPersistedAgents();

  const phases: Array<[string, PhaseFn, string?]> = [
    ['live2d', () => initDefaultLive2DModel()],
    ['knowledge', () => initKnowledge()],
    ['skills', () => initDefaultSkills()],
    [
      'dsh',
      async () => {
        // dsh host boots in-process on a dynamic port. Failure is non-fatal:
        // the agents window simply stays unavailable; other features work.
        try {
          const { startDshHostAndUpdate } = await import('@/dsh/host.js');
          await startDshHostAndUpdate();
        } catch (e: any) {
          log.warn({ err: e?.message }, 'dsh host failed — agents window unavailable');
        }
      },
      'booting',
    ],
    [
      'tools',
      async () => {
        // Builtin + MCP tools must BOTH register before agent init so the
        // tool pool is populated before the first turn binds them (CLAUDE.md
        // invariant). Serial: builtin discovery first, then MCP connect.
        const { initBuiltinTools, syncExternalTools } = await import('@/agents/core/tool-registry.js');
        await initBuiltinTools();
        const externalTools = await loadExternalMcpTools();
        if (externalTools.length) syncExternalTools(externalTools);
        return externalTools.length;
      },
      'loading',
    ],
    [
      'agent',
      async () => {
        // Agent init reads the tool pool — wait for tools phase to settle
        // (builtin + MCP) before compiling the agent.
        const toolsPhase = getBootState().phases['tools'];
        if (toolsPhase && toolsPhase.status !== 'ready' && toolsPhase.status !== 'failed') {
          await new Promise<void>((resolve) => {
            const off = onBootState((s) => {
              const t = s.phases['tools'];
              if (!t || t.status === 'ready' || t.status === 'failed') {
                off();
                resolve();
              }
            });
          });
        }
        return initAgent();
      },
      'compiling',
    ],
    [
      'scheduler',
      async () => {
        // initCron failure must not strand scheduling: setCronCallback only
        // sets a module-level callback — independent of the cron watcher.
        try {
          await initCron();
        } catch (e: any) {
          log.warn({ err: e?.message }, 'initCron failed — wiring schedulers anyway');
        }
        // Hermes async_delegation restart parity: re-deliver any background-task
        // completion the parent never saw, and surface tasks interrupted by the
        // crash. Best-effort — a failure never blocks scheduling.
        try {
          const { restoreBgTasks } = await import('@/agents/coordinator/dispatch/task.js');
          await restoreBgTasks();
        } catch (e: any) {
          log.warn({ err: e?.message }, 'restoreBgTasks failed');
        }
        wireSchedulers();
      },
      'wiring',
    ],
    [
      'gateway',
      async () => {
        // Hermes gateway/ parity: connect enabled messaging platforms (Telegram,
        // Discord, …) so the agent can receive/respond on them. Fire-and-forget
        // — platforms connect in the background; one broken platform never blocks
        // the agent. No-op when no gateway.json or no enabled platforms.
        try {
          const { initGateway, gatewayConfigExists } = await import('@/services/gateway/index.js');
          if (await gatewayConfigExists()) await initGateway();
        } catch (e: any) {
          log.warn({ err: e?.message }, 'initGateway failed — platforms offline');
        }
      },
      'gateway',
    ],
  ];
  // Register every phase up-front so awaitAllPhases() (lucky init) sees the
  // full set; the state machine observes completion via the per-phase wrapper
  // below. Phases are fire-and-forget — serve binds the port and prints its
  // ready line without waiting on them (Hermes parity).
  for (const [name, _fn, detail] of phases) registerPhase(name, detail);

  for (const [name, fn, _detail] of phases) {
    void (async () => {
      markPhaseRunning(name);
      try {
        await fn();
        markPhaseReady(name);
      } catch (e: any) {
        log.warn({ phase: name, err: e?.message }, 'boot phase failed — continuing');
        markPhaseFailed(name, e?.message ?? String(e));
      }
    })();
  }

  // The boot is "ready" once every phase is no longer `pending`. The HTTP
  // listener / TUI binds immediately; the boot screen flips to ready when
  // the last phase settles.
  void (async () => {
    const tick = (): void => {
      const s = getBootState();
      const ps = Object.values(s.phases);
      const allSettled = ps.length > 0 && ps.every((p) => p.status === 'ready' || p.status === 'failed');
      if (allSettled) markBootReady();
    };
    const off = onBootState(tick);
    void off;
  })();
}

/** Reattach persisted agent defs into the in-memory registry (see the call
 *  site above). `listAgentDefs` is mtime-cached, so repeated boots are cheap;
 *  the scan never writes — runtime fields (status / pendingApproval /
 *  pendingCommand) stay recomputed by `registerAgent` on load. */
async function loadPersistedAgents(): Promise<void> {
  const { listAgentDefs, hydrateAgentFromDef } = await import('@/services/bootstrap/agent-store.js');
  const { getAgent, registerAgent } = await import('@/agents/core/registry.js');
  const defs = await listAgentDefs();
  for (const def of defs) {
    if (getAgent(def.name)) continue;
    registerAgent({ ...(await hydrateAgentFromDef(def)), status: 'idle' });
  }
}

/* ── Scheduler callback (CC parity: fire into the owning session, not a scratch). */

function wireSchedulers(): void {
  setCronCallback(async (job) => {
    // CC parity: fire the cron prompt directly into the session that created
    // the job (job.sessionId) — NOT a scratch session. The agent sees the full
    // conversation context (prior turns, project, active tools), so scheduled
    // work anchors to the same project the user is in. `gentle: true` waits
    // for the session to be idle before firing (CC enqueuePendingNotification
    // priority:'later'). Project context is prepended to the prompt (Hermes
    // `_build_job_prompt` parity). The result lands in the session naturally.
    const projectCtx = job.workdir ? await loadProjectContext(job.workdir) : '';
    const prompt = projectCtx ? projectCtx + '\n\n' + job.task : job.task;
    const start = Date.now();
    // Fire-time event (aioncore CronTriggerEventData parity) — the WS bridge
    // relays it so an open conversation can render the cron-trigger artifact
    // row while the run is in flight.
    dispatch(EVENTS.CRON_TRIGGERED, { sessionId: job.sessionId, jobId: job.id, jobName: job.name, triggeredAt: start });
    let result = '',
      err: string | undefined,
      ok = true;
    try {
      // dsh scheduler bridge first: when the session has a live dsh agent,
      // it owns the turn (followup/inject) and lucky's engine stays out —
      // no parallel invoke on the same session log. Bridge failures fall
      // through to the local invoke path.
      const delivered = await deliverViaDshBridge(job.sessionId, job.id, prompt);
      if (delivered) {
        ok = true;
        result = `[delivered via dsh ${delivered}]`;
      } else {
        result = (await invoke(prompt, {
          sessionId: job.sessionId,
          unattended: true,
          gentle: true,
          inlineParks: true,
          cwd: job.workdir,
        })) as string;
        if (result.startsWith('Error: ')) {
          ok = false;
          err = result;
        }
      }
    } catch (e: any) {
      ok = false;
      err = e?.message ?? String(e);
    }
    // Per-fire history record for the cron list/detail UI (CC has no separate
    // run ledger — the session transcript is the history, but the TUI/API
    // render runs from this file).
    await appendCronRun(job.id, {
      ts: start,
      durationMs: Date.now() - start,
      ok,
      error: err,
      result: ok ? result : undefined,
    });
    dispatch(EVENTS.CRON_RESULT, {
      sessionId: job.sessionId,
      text: ok ? result : (err ?? ''),
      jobId: job.id,
      jobName: job.name,
      ok,
    });
    // aioncore SkillSuggestDetector parity: a successful run may have written
    // <workdir>/SKILL_SUGGEST.md — surface it as a skill-suggest artifact.
    if (ok) void checkSkillSuggest(job);
    return result;
  });
}

/** Try delivering a fired cron prompt through the dsh scheduler bridge
 *  (@lucky/dsh-scheduler `luckyScheduler` service). Returns the delivery path
 *  ('followup'|'inject') when a live dsh agent took the message, null when
 *  the host is down / the service is absent / no agent is live for the
 *  session / the bridge throws — every failure is contained here and the
 *  caller falls back to lucky's own invoke path. */
async function deliverViaDshBridge(
  sessionId: string,
  jobId: string,
  prompt: string
): Promise<'followup' | 'inject' | null> {
  try {
    const { isDshHostReady, getDshContext } = await import('@/dsh/host.js');
    if (!isDshHostReady()) return null;
    const ctx = await getDshContext();
    const bridge = ctx.get('luckyScheduler') as
      { deliver(sid: string, jobId: string, prompt: string): 'followup' | 'inject' | 'no-agent' } | undefined;
    if (!bridge) return null;
    const path = bridge.deliver(sessionId, jobId, prompt);
    return path === 'no-agent' ? null : path;
  } catch (e: any) {
    log.debug({ err: e?.message, sessionId }, 'dsh scheduler bridge unavailable');
    return null;
  }
}
