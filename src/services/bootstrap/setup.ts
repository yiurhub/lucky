/** Per-startup setup (CC `entrypoints/setup.ts` parity). Runs the
 *  one-time init (config + permissions + session + persona + agents),
 *  then fires the seven async hot-load phases and wires the scheduler.
 *  Both TUI entry (`src/index.ts`) and HTTP entry (`src/api/server.ts`)
 *  call `setup()` so neither has to know the order of phases. */
import { initOnce } from "./init.js";
import { initDefaultLive2DModel } from "@/services/live2d/live2d.js";
import { loadPlugins } from "@/services/plugins/loader.js";
import { initMemory } from "@/services/providers/memory/provider.js";
import { initKnowledge } from "@/services/memory/knowledge.js";
import { initDefaultSkills, migratePluginSkillCopies } from "@/services/skills/skill.js";
import { loadBuiltinPlugins, initProvider } from "@/services/plugins/loader.js";
import { loadExternalMcpTools } from "@/services/mcp/index.js";
import { initAgent } from "@/agents/index.js";
import { initCron, setCronCallback, appendCronRun } from "@/services/scheduler/cron.js";
import { setTaskExecutor, recoverStaleTasks } from "@/services/scheduler/task.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";
import { resetSession, loadFullMessages, aggregateUsage, createSession, setSessionCwd } from "@/services/session/sessions.js";
import { getSessionPersona } from "@/config/index.js";
import { loadProjectContext } from "@/agents/core/project-context.js";
import { seedForkSession } from "@/agents/coordinator/dispatch/task.js";
import logger from "@/utils/logger.js";
import {
  registerPhase, markPhaseRunning, markPhaseReady, markPhaseFailed,
  markBootRunning, markBootReady, markBootFailed, onBootState, getBootState,
} from "@/services/bootstrap/state.js";
import { whenSessionIdle, isSessionRunning, withSessionWriteSlot, updateAgentState, invoke, registerAgent } from "@/agents/index.js";

const log = logger("scheduler");

/** Async hot-load phase. Each phase runs fire-and-forget after registration
 *  so the HTTP listener can bind before any of them settle — Hermes loads
 *  MCP/skills/memory the same way (background, never blocking boot). */
type PhaseFn = () => Promise<unknown> | void;
const seq = (...fns: PhaseFn[]): PhaseFn => () => fns.reduce<Promise<unknown>>((p, fn) => p.then(() => fn()), Promise.resolve());

/** Boot the process: register every phase synchronously, fire them all
 *  asynchronously, register scheduler callbacks, then return immediately.
 *  The HTTP listener can bind before any phase settles — Hermes parity. */
export async function setup(): Promise<void> {
  markBootRunning();
  await initOnce();

  // Ensure the default "main" session exists so both TUI and HTTP entry
  // points have one immediately. Idempotent — no-op if already on disk.
  await createSession("main");

  // Register the default "main" agent in the in-memory registry so
  // listAgents() always includes it — the `<team>` roster, peer dispatch
  // (@main) and GET /agents all read from the registry. Pure in-memory
  // Map set; no disk write, no agent-store roundtrip. Idempotent.
  {
    const { loadConfig } = await import("@/config/index.js");
    const cfg = loadConfig();
    registerAgent({
      name: "main",
      sessionId: "main",
      model: cfg.defaults.model.primary,
      description: "user's primary session",
      status: "idle",
    });
  }

  // Reattach persisted agent defs (~/.lucky/agents/*.json) into the in-memory
  // registry at boot so the TUI and HTTP both list the user's saved agents
  // immediately (previously only GET /agents reattached them, so the TUI
  // showed just "main"). Read-only scan; `registerAgent` recomputes the
  // runtime fields. Idempotent — skips names already registered.
  await loadPersistedAgents();

  const phases: Array<[string, PhaseFn, string?]> = [
    ["live2d",     () => initDefaultLive2DModel()],
    ["plugins",    () => loadPlugins()],
    ["memory",     () => initMemory()],
    ["knowledge",  () => initKnowledge()],
    ["skills",     seq(migratePluginSkillCopies, () => initDefaultSkills())],
    ["acp",        async () => {
      // Warm the CLI binary index so the management panel's first poll doesn't
      // pay the `where/which` probes. Fire-and-forget; a failure just leaves
      // the index cold (probed lazily later).
      const { cliInstalled } = await import("@/agents/acp/index.js");
      cliInstalled("claude");
      cliInstalled("codex");
    }],
    ["provider",   seq(loadBuiltinPlugins, () => initProvider())],
    ["tools",      async () => {
      // Builtin + MCP tools must BOTH register before agent init so the
      // tool pool is populated before the first turn binds them (CLAUDE.md
      // invariant). Serial: builtin discovery first, then MCP connect.
      const { initBuiltinTools, syncExternalTools } = await import("@/agents/core/tool-registry.js");
      await initBuiltinTools();
      const externalTools = await loadExternalMcpTools();
      if (externalTools.length) syncExternalTools(externalTools);
      return externalTools.length;
    }, "loading"],
    ["agent",      async () => {
      // Agent init reads the tool pool — wait for tools phase to settle
      // (builtin + MCP) before compiling the agent.
      const toolsPhase = getBootState().phases["tools"];
      if (toolsPhase && toolsPhase.status !== "ready" && toolsPhase.status !== "failed") {
        await new Promise<void>((resolve) => {
          const off = onBootState((s) => {
            const t = s.phases["tools"];
            if (!t || t.status === "ready" || t.status === "failed") { off(); resolve(); }
          });
        });
      }
      return initAgent();
    }, "compiling"],
    ["scheduler",  async () => {
      // initCron failure must not strand scheduling: setCronCallback /
      // setTaskExecutor only set module-level callbacks and recoverStaleTasks
      // reads task files — all independent of the cron watcher coming up.
      try { await initCron(); } catch (e: any) { log.warn({ err: e?.message }, "initCron failed — wiring schedulers anyway"); }
      wireSchedulers();
      await recoverStaleTasks();
    }, "wiring"],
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
        log.warn({ phase: name, err: e?.message }, "boot phase failed — continuing");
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
      const allSettled = ps.length > 0 && ps.every((p) => p.status === "ready" || p.status === "failed");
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
  const { listAgentDefs } = await import("@/services/bootstrap/agent-store.js");
  const { getAgent, registerAgent } = await import("@/agents/core/registry.js");
  const defs = await listAgentDefs();
  for (const def of defs) {
    if (getAgent(def.name)) continue;
    registerAgent({
      name: def.name,
      sessionId: def.sessionId,
      parentName: def.parentName,
      model: def.model,
      description: def.description,
      type: def.type,
      cli: def.cli,
      group: def.group,
      enabled: def.enabled,
      status: "idle",
    });
  }
}

/* ── Scheduler callbacks + continuation drain (lifted from the old bootstrap). */

const pendingContinuations = new Map<string, Array<{ prompt: string; enqueuedAt: number }>>();

function enqueueContinuation(sid: string, prompt: string): void {
  const arr = pendingContinuations.get(sid) ?? [];
  arr.push({ prompt, enqueuedAt: Date.now() });
  pendingContinuations.set(sid, arr);
}

async function drainPendingContinuations(userSessionId: string): Promise<void> {
  await whenSessionIdle(userSessionId);
  const pending = pendingContinuations.get(userSessionId);
  if (!pending || pending.length === 0) return;
  const [{ prompt }] = pending;
  pendingContinuations.set(userSessionId, pending.slice(1));
  if (pendingContinuations.get(userSessionId)?.length === 0) pendingContinuations.delete(userSessionId);
  try {
    // gentle: if a user turn sneaked in between whenSessionIdle resolving and
    // this acquire, wait for it instead of aborting it — and never strand the
    // queue (the old isSessionRunning early-return dropped the item silently).
    await invoke(prompt, { sessionId: userSessionId, unattended: true, gentle: true });
  } catch (e: any) {
    log.warn({ sessionId: userSessionId, err: e?.message }, "drain continuation failed");
  }
  if (pendingContinuations.has(userSessionId)) void drainPendingContinuations(userSessionId);
}

async function deliverResultWhenIdle(userSessionId: string, ai: any, eventName: typeof EVENTS.CRON_RESULT | typeof EVENTS.TASK_RESULT, payload: Record<string, unknown>): Promise<void> {
  try {
    await withSessionWriteSlot(userSessionId, () => updateAgentState(userSessionId, { messages: [ai] }));
    dispatch(eventName, { ...payload, sessionId: userSessionId });
    const prompt = "[scheduled task completed] Review the latest assistant message in this session and respond to the user as appropriate.";
    if (isSessionRunning(userSessionId)) enqueueContinuation(userSessionId, prompt);
    else void invoke(prompt, { sessionId: userSessionId, unattended: true, gentle: true }).catch((e: Error) => log.warn({ sessionId: userSessionId, err: e.message }, "continuation invoke failed"));
    void drainPendingContinuations(userSessionId);
  } catch (e) {
    log.warn({ sessionId: userSessionId, err: (e as Error).message }, "deferred result delivery failed");
  }
}

function wireSchedulers(): void {
  setCronCallback(async (job) => {
    // Scratch session anchored to the job's workdir (Hermes `workdir` →
    // TERMINAL_CWD parity): fresh session per run, cwd pinned on it so
    // terminal/file tools + project-context discovery anchor there.
    if (await getSession(job.id)) await resetSession(job.id); else await createSession(job.id, undefined, undefined, job.workdir);
    if (job.workdir) await setSessionCwd(job.id, job.workdir).catch(() => {});
    // Project context goes IN the run prompt (Hermes `_build_job_prompt`
    // parity) — prepended to the job task, not a second system channel.
    const projectCtx = job.workdir ? await loadProjectContext(job.workdir) : "";
    const prompt = projectCtx ? projectCtx + "\n\n" + job.task : job.task;
    const start = Date.now();
    let result = "", err: string | undefined, ok = true;
    try {
      // inlineParks: a tool that needs approval surfaces via `approval:pending`
      // (TUI/live2d popup) and the cron waits for the user's verdict instead of
      // dying on "[Interrupted…]" — CC approval-bubbling for scheduled runs.
      result = await invoke(prompt, { sessionId: job.id, unattended: true, inlineParks: true, cwd: job.workdir }) as string;
      if (result.startsWith("Error: ")) { ok = false; err = result; }
    } catch (e: any) { ok = false; err = e?.message ?? String(e); /* don't re-throw: the cron callback swallows it, skipping propagateResult — fall through so the user session learns the cron failed */ }
    finally {
      const usage = aggregateUsage(await loadFullMessages(job.id).catch(() => []));
      await appendCronRun(job.id, { ts: start, durationMs: Date.now() - start, ok, error: err, result: ok ? result : undefined, usage: usage ? { input: usage.input, output: usage.output } : undefined });
    }
    const propagated = await propagateResult(job.id, ok ? result : (err ?? "(no result)"));
    void deliverResultWhenIdle(job.sessionId, propagated.ai, EVENTS.CRON_RESULT, { text: propagated.text, assistantMsg: propagated.assistantMsg, usage: propagated.usage, jobId: job.id });
    return result;
  });

  setTaskExecutor(async (task) => {
    // CC fork parity: the scratch session inherits the originating session's
    // persona + cwd, then gets seeded with the parent's message history so
    // the task isn't blind.
    const parentPersona = getSessionPersona(task.sessionId) || undefined;
    if (!(await getSession(task.id))) await createSession(task.id, parentPersona, undefined, task.cwd);
    if (task.cwd) await setSessionCwd(task.id, task.cwd).catch(() => {});
    try { await seedForkSession(task.id, task.sessionId); } catch { /* best-effort seed */ }
    // inlineParks: surface approvals via `approval:pending` (TUI/live2d popup)
    // and wait for the verdict instead of dying on "[Interrupted…]".
    const result = await invoke(task.description || task.name, { sessionId: task.id, unattended: true, inlineParks: true, cwd: task.cwd }) as string;
    const usage = aggregateUsage(await loadFullMessages(task.id).catch(() => [])) ?? null;
    const { completeTaskWithUsage } = await import("@/services/scheduler/task.js");
    await completeTaskWithUsage(task.id, result, usage);
    const propagated = await propagateResult(task.id, result);
    void deliverResultWhenIdle(task.sessionId, propagated.ai, EVENTS.TASK_RESULT, { text: propagated.text, taskId: task.id, assistantMsg: propagated.assistantMsg, usage: propagated.usage });
    return result;
  });
}

async function propagateResult(scratchSessionId: string, result: string) {
  const { AIMessage } = await import("@langchain/core/messages");
  const agg = aggregateUsage(await loadFullMessages(scratchSessionId));
  const ai = new AIMessage({ content: result, response_metadata: { sourceSessionId: scratchSessionId } });
  if (agg) (ai as any).usage_metadata = { total_tokens: agg.total, input_tokens: agg.input, output_tokens: agg.output };
  return { ai, text: result, assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result }, usage: agg ? { input: agg.input, output: agg.output } : undefined };
}

import { getSession } from "@/services/session/sessions.js";