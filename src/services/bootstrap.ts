/** Shared backend bootstrap. Both src/index.ts (TUI/CLI) and src/api/server.ts
 *  (HTTP API) call initCoreServices() to bring up the same backing services.
 *  No central directory pre-create: the ~/.lucky/ root is ensured by
 *  loadConfig(); every data subdirectory is owned by the service that uses it. */

import { AIMessage } from "@langchain/core/messages";
import createLogger, { installProcessLog, startup } from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";
import { initPermissionStore } from "@/agents/permissions.js";
import { hydrateMode } from "@/agents/mode-store.js";
import { initFilesystem } from "./filesystem.js";
import { initPersona } from "./persona.js";
import { initDefaultLive2DModel } from "./live2d.js";
import { initMemory } from "./providers/memory/provider.js";
import { initKnowledge } from "./knowledge.js";
import { initDefaultSkills, migratePluginSkillCopies } from "./skill.js";
import { loadBuiltinPlugins, loadPlugins, initProvider } from "./plugins/loader.js";
import { loadExternalMcpTools } from "./mcp-client.js";
import { initAgent, invoke, updateAgentState, withSessionWriteSlot, isSessionRunning, whenSessionIdle } from "@/agents/index.js";
import { createSession, getSession, getActiveSessionId, setActiveSession } from "./sessions.js";
import { initCron, setCronCallback, appendCronRun } from "./cron.js";
import { setTaskExecutor, recoverStaleTasks } from "./task.js";
import { dispatch, EVENTS } from "./events.js";
import { resetSession, loadFullMessages, aggregateUsage } from "./sessions.js";
import { getEffectiveModelConfig } from "./providers.js";

/** Idempotency latch — `lucky serve` reaches initCoreServices through TWO call
 *  sites (main entry + serve action). Without a guard every external MCP
 *  server spawns a second stdio child and tools re-register with duplicate
 *  name warnings. Flag flips before the first await so a concurrent re-entry
 *  is also a no-op. */
let coreInitialised = false;

/** Boots config, persona, memory, knowledge, skills, MCP tools, the agent,
 *  and cron/task schedulers. Steps are numbered and order matters:
 *  external MCP tools must load before initAgent() compiles the graph
 *  (callModel rebinds tools each turn, but builtins are baked in at compile). */
export async function initCoreServices(): Promise<void> {
  if (coreInitialised) return;
  coreInitialised = true;

  // 0. Process event bridge — installed first so async failures during
  //    bring-up still land in ~/.lucky/logs/process.log. Idempotent.
  installProcessLog();

  // 0b. Top-of-screen banner — must precede any phase so the first thing
  //     the user sees is the wordmark, not a lone spinner.
  startup.banner("starting up");

  // 0c. Register every background phase SYNCHRONOUSLY (before the first
  //     await). The boot screen's first render must show the full tree —
  //     a partial registration is what caused the "logo first, phases
  //     pop in" UX regression. Setup of each phase runs fire-and-forget
  //     after registration; only state.done / notify() happen later.
  // 3-6. Independent data services — fire-and-forget. Each renders its
  //      own spinner via startup.phase; the HTTP listener binds before
  //      any of them settle (server.ts), so a slow mem0 probe / skills
  //      load doesn't gate the port. Tools sync in lazily via
  //      `callModel` rebinding per turn; missing tools on the very first
  //      turn is the deliberate trade-off vs the old "wait 30s for MCP".
  // loadBuiltinPlugins chains inside the "provider" phase via seq so its
  // builtins are registered before initProvider activates them — used to be
  // an awaited block here.
  type PhaseFn = (report: import("@/utils/logger.js").PhaseReporter) => Promise<unknown> | void;
  const seq = (...fns: PhaseFn[]): PhaseFn => (r) => fns.reduce<Promise<unknown>>((p, fn) => p.then(() => fn(r)), Promise.resolve());
  const bgPhases: Array<[string, PhaseFn, string?]> = [
    ["live2d",     () => initDefaultLive2DModel()],
    ["filesystem", () => initFilesystem("main")],
    ["plugins",    () => loadPlugins()],
    ["memory",     (r) => initMemory(r)],
    ["knowledge",  () => initKnowledge()],
    ["skills",     seq(migratePluginSkillCopies, (r) => initDefaultSkills(r))],
    ["provider",   seq(loadBuiltinPlugins, () => initProvider())],
    ["MCP tools",  async (r) => {
      const externalTools = await loadExternalMcpTools(r);
      if (externalTools.length) {
        const { syncExternalTools } = await import("@/agents/tools.js");
        syncExternalTools(externalTools);
      }
      return externalTools.length;
    }, "loading"],
    ["agent",      () => initAgent(), "compiling"],
    ["scheduler",  async () => {
      await initCron();
      wireSchedulers();
      await recoverStaleTasks();
    }, "wiring"],
  ];
  bgPhases.forEach(([name, fn, detail]) =>
    void startup.phase(name, fn, detail ? { detail } : undefined),
  );

  // 1. Config — ensures ~/.lucky/ exists and seeds default config.json.
  loadConfig();

  // 1c. Permission store — separate ~/.lucky/permissions.json so runtime-added
  //     "don't ask again" rules never pollute config.json (CC keeps them in
  //     settings.local.json). Primes the in-memory store before any tool call.
  //     hydrateMode restores the persisted runtime mode (CC defaultMode parity)
  //     before initAgent compiles a graph that reads it per turn.
  initPermissionStore();
  hydrateMode();

  // 1b. Default session — createSession is idempotent (returns existing
  //     or creates). Done so the live2d settings window's personas:current
  //     IPC doesn't ENOENT on a fresh install.
  await createSession("main");
  // Seed the active session so server-side "current" lookups (the cron/task
  // dispatch gate, the sessions list's active flag) resolve to a real id
  // until a client explicitly binds another.
  setActiveSession("main");

  // 2. Persona — inline (later steps read it).
  await initPersona();

  // Register the "main" agent so the TUI multi-agent panel and the
  // /agents command always have at least one entry. Done synchronously
  // here (no I/O) — the agent's session is created on first invoke.
  {
    const { registerAgent } = await import("@/agents/registry.js");
    const { loadConfig } = await import("@/config/index.js");
    const cfg = loadConfig();
    registerAgent({
      name: "main",
      sessionId: "main",
      persona: cfg.personas?.[0]?.name ?? "lucky",
      model: cfg.defaults.model.primary,
      description: "user's primary session",
      status: "idle",
    });
  }
}

const log = createLogger("scheduler");

/** Build the propagated reply AIMessage from a scratch session's run,
 *  accumulating usage across every scratch turn so multi-turn delegated runs
 *  don't under-bill intermediate turns. Does NOT persist — the caller hands the
 *  message to `deliverResultWhenIdle`, which gates both the checkpoint write and
 *  the UI dispatch on the session being idle. */
async function propagateResult(scratchSessionId: string, result: string) {
  const agg = aggregateUsage(await loadFullMessages(scratchSessionId));
  const ai = new AIMessage({ content: result, response_metadata: { sourceSessionId: scratchSessionId } });
  if (agg) {
    (ai as any).usage_metadata = {
      total_tokens: agg.total,
      input_tokens: agg.input,
      output_tokens: agg.output,
      input_token_details: {
        ...(agg.cacheRead ? { cache_read: agg.cacheRead } : {}),
        ...(agg.cacheWrite ? { cache_creation: agg.cacheWrite } : {}),
      },
    };
  }
  return {
    ai,
    text: result,
    assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
    usage: agg ? { input: agg.input, output: agg.output } : undefined,
  };
}

/** Per-session queue of pending cron/task continuations. CC parity —
 *  `src/hooks/useInboxPoller.ts:855,914` (Hermes parallel:
 *  `agent_runtime_helpers.py:turn_gate.py`). When a scheduled run finishes
 *  while the user session is mid-turn, the reply is queued here and drained
 *  once the live turn ends, so the scheduler NEVER races the in-flight
 *  checkpoint and the NEVER prematurely aborts (Hermes note_turn_start is
 *  diagnostic-only — Lucky drains via whenSessionIdle which is the runtime
 *  gate that backs both writeback and continuation). Drains run while
 *  holding no other lock; the continuation invoke re-enters acquireRun
 *  which sees the queue-empty state. */
const pendingContinuations = new Map<string, Array<{ prompt: string; enqueuedAt: number }>>();

/** Enqueue a continuation prompt for `sid`. Multiple cron/task results
 *  arriving while busy all queue; drained in FIFO. The latest prompt's
 *  content carries the most recent context but earlier ones are kept
 *  so the LLM sees the chained history. */
function enqueueContinuation(sid: string, prompt: string): void {
  const arr = pendingContinuations.get(sid) ?? [];
  arr.push({ prompt, enqueuedAt: Date.now() });
  pendingContinuations.set(sid, arr);
}

/** Persist the propagated reply into the user's session AND surface it to the
 *  UI. Mirrors CC `useInboxPoller.ts:843-858,876-934`:
 *   1. Writeback the reply (usage + content) ALWAYS — never gated on busy.
 *      The writeback goes through `withSessionWriteSlot` which already
 *      drains any live run, so even an in-flight turn receives the
 *      reply without aborting it.
 *   2. If the session is busy, QUEUE the continuation invoke (NOT skipped,
 *      NOT fired); otherwise FIRE it immediately.
 *   3. Always kick off a drain — `whenSessionIdle` resolves once the live
 *      turn ends; the drain flushes pending continuations in FIFO. */
async function deliverResultWhenIdle(
  userSessionId: string,
  ai: AIMessage,
  eventName: typeof EVENTS.CRON_RESULT | typeof EVENTS.TASK_RESULT,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    // 1. Writeback — never skip, even when busy. withSessionWriteSlot already
    //    drains any in-flight run before claiming its own brief write slot.
    await withSessionWriteSlot(userSessionId, () => updateAgentState(userSessionId, { messages: [ai] }));
    // CC/Hermes parity — dispatch unconditionally so every WS client subscribed
    // to the events stream (TUI, live2d, custom SSE consumers) gets the bubble
    // signal. The old `userSessionId === getActiveSessionId()` gate silently
    // dropped the event whenever the user ran `lucky serve` without a TUI
    // connected — `getActiveSessionId()` is null in that mode, so the gate
    // never fired and live2d never knew the cron/task finished. WS clients
    // already filter by `?sessionId=…` on their end (ws-events.ts:43-52),
    // which is the correct place to scope cross-session traffic.
    dispatch(eventName, { ...payload, sessionId: userSessionId });
    // 2. Continuation — queue when busy, fire when idle. CC equivalent of
    //    `inbox.messages.filter(m => m.status === 'pending')` — the inbox is
    //    a per-session pending-continuation queue; the poller drains on idle.
    const prompt = "[scheduled task completed] Review the latest assistant message in this session and respond to the user as appropriate.";
    if (isSessionRunning(userSessionId)) {
      log.info({ sessionId: userSessionId }, "session busy — queuing continuation");
      enqueueContinuation(userSessionId, prompt);
    } else {
      void invoke(prompt, { sessionId: userSessionId, unattended: true })
        .catch((e: Error) => log.warn({ sessionId: userSessionId, err: e.message }, "continuation invoke failed"));
    }
    // 3. Drain pending. No-op when nothing is queued; otherwise flushes
    //    FIFO once whenSessionIdle resolves. Mirrors the InboxPoller's
    //    "Session idle, delivering N pending messages" branch.
    void drainPendingContinuations(userSessionId);
  } catch (e) {
    log.warn({ sessionId: userSessionId, err: (e as Error).message }, "deferred result delivery failed");
  }
}

/** Fire pending continuations in FIFO once the session is idle, then drain
 *  the queue. Stops at the FIRST idle moment to avoid clobbering a fresh
 *  run that just started (e.g. user typed while we were draining) — the
 *  next drain call picks up any leftovers. */
async function drainPendingContinuations(userSessionId: string): Promise<void> {
  await whenSessionIdle(userSessionId);
  // After whenSessionIdle resolves, the gate may have re-opened (another
  // turn started in the gap). Drain ONLY if it stayed open; otherwise
  // the live turn's success path will eventually re-trigger drain when
  // its writeback fires.
  if (isSessionRunning(userSessionId)) return;
  const pending = pendingContinuations.get(userSessionId);
  if (!pending || pending.length === 0) return;
  // FIFO first entry — set the queue to the tail before invoking so a
  // further arrive while we invoke re-queues correctly.
  const [{ prompt }] = pending;
  pendingContinuations.set(userSessionId, pending.slice(1));
  if (pendingContinuations.get(userSessionId)?.length === 0) pendingContinuations.delete(userSessionId);
  try {
    await invoke(prompt, { sessionId: userSessionId, unattended: true });
    log.info({ sessionId: userSessionId, remaining: pendingContinuations.get(userSessionId)?.length ?? 0 }, "drained pending continuation");
  } catch (e: any) {
    log.warn({ sessionId: userSessionId, err: e?.message }, "drain continuation failed");
  }
  // If more queued during the invoke, kick another drain that waits again.
  if (pendingContinuations.has(userSessionId)) {
    void drainPendingContinuations(userSessionId);
  }
}

/** Register the agent executor for cron + task triggers and recover any jobs
 *  interrupted by a previous crash. Runs once at the end of core init. */
function wireSchedulers(): void {
  setCronCallback(async (job) => {
    // Idempotent: reset if exists (wipe checkpoint scratch), else create.
    if (await getSession(job.id)) await resetSession(job.id);
    else await createSession(job.id);

    try {
      const { fireDelegation, kwargsFrom } = await import("@/services/providers/memory/hooks.js");
      void fireDelegation(kwargsFrom({ sessionId: job.id, taskContext: { type: "cron", taskId: job.id } }), { type: "cron", taskId: job.id });
    } catch { /* provider module not loaded — built-ins run alone */ }

    const start = Date.now();
    let result = "", err: string | undefined, ok = true;
    try {
      result = await invoke(job.task, { sessionId: job.id, unattended: true }) as string;
      if (result.startsWith("Error: ")) { ok = false; err = result; }
    } catch (e: any) {
      ok = false; err = e?.message ?? String(e); throw e;
    } finally {
      const usage = aggregateUsage(await loadFullMessages(job.id).catch(() => []));
      let cost: number | undefined = undefined;
      if (usage) {
        const session = await getSession(job.id);
        if (session) {
          const modelCfg = getEffectiveModelConfig(session.config.model);
          const modelCost = modelCfg?.model.cost;
          if (modelCost) {
            const nonCachedInput = Math.max(0, usage.input - (usage.cacheRead ?? 0));
            cost = (nonCachedInput * modelCost.input + usage.output * (modelCost.output ?? 0) + (usage.cacheRead ?? 0) * (modelCost.cacheRead ?? 0) + (usage.cacheWrite ?? 0) * (modelCost.cacheWrite ?? 0)) / 1_000_000;
          }
        }
      }
      await appendCronRun(job.id, { ts: start, durationMs: Date.now() - start, ok, error: err, result: ok ? result : undefined, usage: usage ? { input: usage.input, output: usage.output, cost } : undefined });
    }

    const propagated = await propagateResult(job.id, ok ? result : (err ?? "(no result)"));
    // Lift cost out of the try/finally so deliverResultWhenIdle sees it.
    let cronCost: number | undefined;
    const usageSnapshot = aggregateUsage(await loadFullMessages(job.id).catch(() => []));
    if (usageSnapshot) {
      const session = await getSession(job.id);
      const modelCost = session ? getEffectiveModelConfig(session.config.model)?.model.cost : undefined;
      if (modelCost) {
        const nonCachedInput = Math.max(0, usageSnapshot.input - (usageSnapshot.cacheRead ?? 0));
        cronCost = (nonCachedInput * modelCost.input + usageSnapshot.output * (modelCost.output ?? 0) + (usageSnapshot.cacheRead ?? 0) * (modelCost.cacheRead ?? 0) + (usageSnapshot.cacheWrite ?? 0) * (modelCost.cacheWrite ?? 0)) / 1_000_000;
      }
    }
    void deliverResultWhenIdle(job.sessionId, propagated.ai, EVENTS.CRON_RESULT, {
      text: propagated.text,
      assistantMsg: propagated.assistantMsg,
      // CC/Hermes parity — pass the scratch session's aggregated usage + cost
      // to the bus so dashboards (TUI token bar, live2d panel) can read it
      // without re-querying the scratch session. `cost` is included so the
      // TUI cron row matches the cron history stored by `appendCronRun`.
      usage: propagated.usage ? { ...propagated.usage, cost: cronCost } : undefined,
      jobId: job.id,
    });
    return result;
  });

  setTaskExecutor(async (task) => {
    if (!(await getSession(task.id))) await createSession(task.id);
    try {
      const { fireDelegation, kwargsFrom } = await import("@/services/providers/memory/hooks.js");
      void fireDelegation(kwargsFrom({ sessionId: task.id, taskContext: { type: "task", taskId: task.id } }), { type: "task", taskId: task.id });
    } catch { /* provider module not loaded — built-ins run alone */ }
    const result = await invoke(task.description || task.name, { sessionId: task.id, unattended: true }) as string;
    // Capture usage before task completes (and scratch session is deleted)
    const usage = aggregateUsage(await loadFullMessages(task.id).catch(() => [])) ?? null;
    const { completeTaskWithUsage } = await import("@/services/task.js");
    await completeTaskWithUsage(task.id, result, usage);
    const propagated = await propagateResult(task.id, result);
    void deliverResultWhenIdle(task.sessionId, propagated.ai, EVENTS.TASK_RESULT, {
      text: propagated.text,
      taskId: task.id,
      assistantMsg: propagated.assistantMsg,
      // See CRON_RESULT comment above — propagate token usage to the bus so
      // consumers can display cost without re-loading the scratch session.
      usage: propagated.usage,
    });
    return result;
  });
}
