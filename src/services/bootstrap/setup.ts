/** Per-startup setup (CC `entrypoints/setup.ts` parity). Runs the
 *  one-time init (config + permissions + session + persona + agents),
 *  then fires the async hot-load phases. The dsh host (phase `dsh`) owns the
 *  plugin rows — cron engine lifecycle + gateway engine live there now.
 *  Both TUI entry (`src/index.ts`) and HTTP entry (`src/api/server.ts`)
 *  call `setup()` so neither has to know the order of phases. */
import { initOnce } from './init.js';
import { initDefaultLive2DModel } from '@/services/live2d/live2d.js';
import { initKnowledge } from '@/services/memory/knowledge.js';
import { initDefaultSkills } from '@/services/skills/skill.js';
import { loadExternalMcpTools } from '@/services/mcp/index.js';
import { initAgent, registerAgent  } from '@/agents/index.js';
import { createSession } from '@/services/session/sessions.js';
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
 *  asynchronously, then return immediately.
 *  The HTTP listener can bind before any phase settles — Hermes parity. */
export async function setup(): Promise<void> {
  markBootRunning();
  await initOnce();

  // Register the default "main" agent in the in-memory registry so
  // listAgents() always includes it — the `<team>` roster, peer dispatch
  // (@main) and GET /agents all read from the registry. Pure in-memory
  // Map set; no disk write, no agent-store roundtrip. Idempotent.
  // The session row itself materializes in the dsh store when the host
  // boots (the dsh phase below) — a host-less boot has no session store.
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
          const { startDshHost } = await import('@/dsh/host.js');
          await startDshHost();
          // Ensure the default "main" session exists in the dsh store so the
          // session list has one immediately (idempotent — a legacy row or an
          // existing log is left alone). Anchored to the backend's cwd: the
          // dsh sidebar groups sessions by workspace, and a cwd-less session
          // never appears in any workspace list.
          await createSession('main', undefined, undefined, process.cwd());
        } catch (e: any) {
          log.warn({ err: e?.message }, 'dsh host failed — agents window unavailable');
        }
      },
      'booting',
    ],
    [
      'tools',
      async () => {
        // Builtin tools register before agent init so the tool pool is
        // populated before the first turn binds them (CLAUDE.md invariant).
        // MCP servers mount on the dsh host's ctx.tools (dsh-mcp-client
        // rows); the pool unions that registry per turn via syncDshTools.
        const { initBuiltinTools } = await import('@/agents/core/tool-registry.js');
        await initBuiltinTools();
        return loadExternalMcpTools();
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
        // Cron engine lifecycle moved to the @lucky/dsh-scheduler plugin
        // (boots with the dsh host; croner fires land on the session's dsh
        // agent as followup/inject). This phase keeps only the background-
        // task restart delivery.
        // Hermes async_delegation restart parity: re-deliver any background-task
        // completion the parent never saw, and surface tasks interrupted by the
        // crash. Best-effort — a failure never blocks scheduling.
        try {
          const { restoreBgTasks } = await import('@/agents/coordinator/dispatch/task.js');
          await restoreBgTasks();
        } catch (e: any) {
          log.warn({ err: e?.message }, 'restoreBgTasks failed');
        }
      },
      'wiring',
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
