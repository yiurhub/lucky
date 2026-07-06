/** Shared backend bootstrap. Both src/index.ts (TUI/CLI) and src/api/server.ts
 *  (HTTP API) call initCoreServices() to bring up the same backing services.
 *  No central directory pre-create: the ~/.lucky/ root is ensured by
 *  loadConfig(); every data subdirectory is owned by the service that uses it. */

import { AIMessage } from "@langchain/core/messages";
import { installProcessLog, startup } from "@/utils/logger.js";
import { loadConfig } from "@/config/index.js";
import { initFilesystem } from "./filesystem.js";
import { initPersona } from "./persona.js";
import { initDefaultLive2DModel } from "./live2d.js";
import { initMemory } from "./providers/memory-provider.js";
import { initKnowledge } from "./knowledge.js";
import { initDefaultSkills } from "./skill.js";
import { loadPlugins, initProvider } from "./plugin-loader.js";
import { loadExternalMcpTools } from "./mcp-client.js";
import { initAgent, invoke, updateAgentState } from "@/agents/index.js";
import { createSession, getSession, getActiveSessionId, setActiveSession } from "./sessions.js";
import { initCron, setCronCallback, appendCronRun } from "./cron.js";
import { setTaskExecutor, recoverStaleTasks } from "./task.js";
import { dispatch, EVENTS } from "./events.js";
import { resetSession, loadFullMessages } from "./sessions.js";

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
  initPersona();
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
  const bgPhases: Array<[string, (report: import("@/utils/logger.js").PhaseReporter) => Promise<unknown>]> = [
    ["filesystem", () => initFilesystem("main")],
    ["plugins",    () => loadPlugins()],
    ["memory",     (r) => initMemory(r)],
    ["knowledge",  () => initKnowledge()],
    ["skills",     (r) => initDefaultSkills(r)],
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

  await startup.phase("scheduler", async () => {
    await initCron();
    wireSchedulers();
  }, "wiring");
}

/** Forward the scratch's final reply to the user's real session, accumulating
 *  usage across every assistant turn. Cron/task runs can span multiple LLM
 *  turns, so the propagated message carries the full run cost (final-turn
 *  slice alone would silently under-bill intermediate turns). Every field
 *  is set from real provider-reported numbers — aggregate input_tokens too,
 *  not just total/output, so the user session's cumulative cost reads
 *  honestly instead of relying on extractUsage's `total - output` fallback. */
async function propagateResult(userSessionId: string, scratchSessionId: string, result: string) {
  const msgs = await loadFullMessages(scratchSessionId);
  let totalTokens = 0, inputTokens = 0, outputTokens = 0, cacheRead = 0, cacheWrite = 0;
  let hasUsage = false;
  for (const m of msgs) {
    if (m.role !== "assistant") continue;
    if (typeof m.usageTokens === "number") { totalTokens += m.usageTokens; hasUsage = true; }
    if (typeof m.inputTokens === "number") inputTokens += m.inputTokens;
    if (typeof m.outputTokens === "number") outputTokens += m.outputTokens;
    if (typeof m.cacheRead === "number") cacheRead += m.cacheRead;
    if (typeof m.cacheWrite === "number") cacheWrite += m.cacheWrite;
  }
  const ai = new AIMessage({ content: result, response_metadata: { sourceSessionId: scratchSessionId } });
  if (hasUsage) {
    (ai as any).usage_metadata = {
      total_tokens: totalTokens,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      input_token_details: {
        ...(cacheRead ? { cache_read: cacheRead } : {}),
        ...(cacheWrite ? { cache_creation: cacheWrite } : {}),
      },
    };
  }
  await updateAgentState(userSessionId, { messages: [ai] });
  return {
    text: result,
    assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
    usage: hasUsage ? { input: inputTokens, output: outputTokens } : undefined,
  };
}

/** Register the agent executor for cron + task triggers and recover any jobs
 *  interrupted by a previous crash. Runs once at the end of core init. */
function wireSchedulers(): void {
  setCronCallback(async (job) => {
    // Idempotent: reset if exists (wipe checkpoint scratch), else create.
    if (await getSession(job.id)) await resetSession(job.id);
    else await createSession(job.id);

    try {
      const { fireDelegation } = await import("@/services/providers/memory-provider-hooks.js");
      void fireDelegation({ sessionId: job.id }, { type: "cron", taskId: job.id });
    } catch { /* provider module not loaded — built-ins run alone */ }

    const start = Date.now();
    let result = "", err: string | undefined, ok = true;
    try {
      result = await invoke(job.task, { sessionId: job.id, unattended: true }) as string;
      if (result.startsWith("Error: ")) { ok = false; err = result; }
    } catch (e: any) {
      ok = false; err = e?.message ?? String(e); throw e;
    } finally {
      const usage = await loadFullMessages(job.id).then((msgs) => {
        let input = 0, output = 0;
        for (const m of msgs) {
          if (m.role !== "assistant") continue;
          if (typeof m.inputTokens === "number") input += m.inputTokens;
          if (typeof m.outputTokens === "number") output += m.outputTokens;
        }
        return input > 0 || output > 0 ? { input, output } : undefined;
      }).catch(() => undefined);
      await appendCronRun(job.id, { ts: start, durationMs: Date.now() - start, ok, error: err, result: ok ? result : undefined, usage });
    }

    const propagated = await propagateResult(job.sessionId, job.id, ok ? result : (err ?? "(no result)"));
    const active = getActiveSessionId();
    if (job.sessionId === active) {
      dispatch(EVENTS.CRON_RESULT, {
        text: propagated.text,
        sessionId: job.sessionId,
        assistantMsg: propagated.assistantMsg,
      });
    }
    return result;
  });

  setTaskExecutor(async (task) => {
    if (!(await getSession(task.id))) await createSession(task.id);
    try {
      const { fireDelegation } = await import("@/services/providers/memory-provider-hooks.js");
      void fireDelegation({ sessionId: task.id }, { type: "task", taskId: task.id });
    } catch { /* provider module not loaded — built-ins run alone */ }
    const result = await invoke(task.description || task.name, { sessionId: task.id, unattended: true }) as string;
    const propagated = await propagateResult(task.sessionId, task.id, result);
    const active = getActiveSessionId();
    if (task.sessionId === active) {
      dispatch(EVENTS.TASK_RESULT, {
        text: propagated.text,
        sessionId: task.sessionId,
        taskId: task.id,
        assistantMsg: propagated.assistantMsg,
      });
    }
    return result;
  });

  recoverStaleTasks();
}
