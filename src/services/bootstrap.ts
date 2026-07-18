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
import { initAgent, invoke, updateAgentState, withSessionWriteSlot, isSessionRunning } from "@/agents/index.js";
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

  // 2. Persona + Live2D seeding. Persona inline (later steps read it);
  //    Live2D extraction is fire-and-forget — wrapping as a phase gives
  //    the boot screen a per-phase unzip animation. Non-fatal.
  await initPersona();
  void startup.phase("live2d", async () => {
    const reason = initDefaultLive2DModel();
    if (reason) throw new Error(reason);
  });

  // 3-5. Independent data services — fire-and-forget. Each renders its
  //      own spinner via startup.phase; the HTTP listener binds before
  //      any of them settle (server.ts), so a slow mem0 probe / skills
  //      load doesn't gate the port. Tools sync in lazily via
  //      `callModel` rebinding per turn; missing tools on the very first
  //      turn is the deliberate trade-off vs the old "wait 30s for MCP".
  // Builtins register AHEAD of the fire-and-forget phases so the "provider"
  // phase (initProvider) finds mem0 already in the registry. Awaited rather
  // than fire-and-forget for that reason; the cost is one entry import, the
  // same work the old static import paid at module load. User plugins still
  // load concurrently below and override on the next boot (last writer wins).
  await loadBuiltinPlugins();
  const bgPhases: Array<[string, (report: import("@/utils/logger.js").PhaseReporter) => Promise<unknown>]> = [
    ["filesystem", () => initFilesystem("main")],
    ["plugins",    () => loadPlugins()],
    ["memory",     (r) => initMemory(r)],
    ["knowledge",  () => initKnowledge()],
    ["skills",     async (r) => { await migratePluginSkillCopies(); await initDefaultSkills(r); }],
    ["provider",   () => initProvider()],
  ];
  bgPhases.forEach(([name, fn]) => void startup.phase(name, fn));

  // 5b. External MCP — fire-and-forget so a slow stdio handshake doesn't
  //     gate bind. The boot screen keeps rendering its per-server progress
  //     until it settles; tools sync in via `syncExternalTools` on the next
  //     turn (callModel rebinds each turn), so first chat may not see MCP
  //     tools until the next turn. Always non-fatal.
  void startup.phase("MCP tools", async (report) => {
    const externalTools = await loadExternalMcpTools(report);
    if (externalTools.length) {
      const { syncExternalTools } = await import("@/agents/tools.js");
      syncExternalTools(externalTools);
    }
    return externalTools.length;
  }, { detail: "loading" });

  // 6. Compile the agent (LLM + builtins + checkpointer) in the background.
  //    `initAgent` is single-flight (returns the same Promise to every caller)
  //    and the first `invoke()` awaits `agentReady()` before using the
  //    compiled graph. Fire-and-forget — graph compile pays for two
  //    `createLLM` calls + two `compileGraph` passes, and the HTTP listener
  //    binds before it settles.
  void startup.phase("agent", () => initAgent(), { detail: "compiling" });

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

  await startup.phase("scheduler", async () => {
    await initCron();
    wireSchedulers();
    await recoverStaleTasks();
  }, "wiring");
}

const log = createLogger("scheduler");

/** Build the propagated reply AIMessage for the user's real session,
 *  accumulating usage across every scratch turn so multi-turn delegated runs
 *  don't under-bill intermediate turns. Does NOT persist — the caller hands the
 *  message to `deliverResultWhenIdle`, which gates both the checkpoint write and
 *  the UI dispatch on the session being idle. */
async function propagateResult(userSessionId: string, scratchSessionId: string, result: string) {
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

/** Persist the propagated reply into the user's session AND surface it to the
 *  UI — both after the session goes idle, the write under an exclusive write
 *  slot so it can't race the live graph's checkpoint. Together this means a
 *  cron/task finishing mid-turn neither injects a bubble into the running turn
 *  nor mutates its checkpoint underneath it. Fire-and-forget: a long user turn
 *  must not block the scheduler callback, but the delivery itself waits.
 *  Continuation: once the write completes, fire a follow-up invoke on the user
 *  session so the agent processes the cron/task result rather than waiting for
 *  the user's next input. Gated on `!isSessionRunning` — firing while a turn is
 *  live would race the in-flight checkpoint. */
async function deliverResultWhenIdle(
  userSessionId: string,
  ai: AIMessage,
  eventName: typeof EVENTS.CRON_RESULT | typeof EVENTS.TASK_RESULT,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await withSessionWriteSlot(userSessionId, () => updateAgentState(userSessionId, { messages: [ai] }));
    if (userSessionId === getActiveSessionId()) {
      dispatch(eventName, { ...payload, sessionId: userSessionId });
    }
    if (!isSessionRunning(userSessionId)) {
      void invoke("[scheduled task completed] Review the latest assistant message in this session and respond to the user as appropriate.", { sessionId: userSessionId, unattended: true })
        .catch((e: Error) => log.warn({ sessionId: userSessionId, err: e.message }, "continuation invoke failed"));
    }
  } catch (e) {
    log.warn({ sessionId: userSessionId, err: (e as Error).message }, "deferred result delivery failed");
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

    const propagated = await propagateResult(job.sessionId, job.id, ok ? result : (err ?? "(no result)"));
    void deliverResultWhenIdle(job.sessionId, propagated.ai, EVENTS.CRON_RESULT, {
      text: propagated.text,
      assistantMsg: propagated.assistantMsg,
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
    const propagated = await propagateResult(task.sessionId, task.id, result);
    void deliverResultWhenIdle(task.sessionId, propagated.ai, EVENTS.TASK_RESULT, {
      text: propagated.text,
      taskId: task.id,
      assistantMsg: propagated.assistantMsg,
    });
    return result;
  });
}
