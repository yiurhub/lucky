// Shared backend bootstrap. Both src/index.ts (TUI/CLI) and src/api/server.ts
// (HTTP API) call initCoreServices() to bring up the same backing services —
// config, git history store, default persona + model, memory, knowledge,
// skills, external MCP tools, agent runtime, and the cron/task schedulers
// wired to the agent. Each entry point then layers its own additions on top
// (API: TTS + sessions + Hono).
//
// No central directory pre-create step. The ~/.lucky/ root is ensured by
// loadConfig(); every data subdirectory is owned by the service that uses it
// and created inside its own initXxx() (filesystem → file-history/<sid>,
// cron → cron/, knowledge → knowledge/, skill → workspaces/skills/,
// live2d → live2d/, task → tasks/, memory → its vector store dir).

import { AIMessage } from "@langchain/core/messages";
import { installProcessLog, startup } from "@/utils/logger.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("bootstrap");
import { loadConfig } from "@/config/index.js";
import { initFilesystem } from "./filesystem.js";
import { initPersona } from "./persona.js";
import { initDefaultLive2DModel } from "./live2d.js";
import { initMemory } from "./memory.js";
import { initKnowledge } from "./knowledge.js";
import { initDefaultSkills } from "./skill.js";
import { loadExternalMcpTools } from "./mcp-client.js";
import { initAgent, invoke, updateAgentState } from "@/agents/index.js";
import { createSession, getSession } from "./sessions.js";
import { initCron, setCronCallback, appendCronRun } from "./cron.js";
import { setTaskExecutor, recoverStaleTasks } from "./task.js";
import { dispatch, EVENTS } from "./events.js";
import { resetSession, loadFullMessages, type SessionMessage } from "./sessions.js";

// Set true on the first initCoreServices() call; see the latch at the top of
// the function for why this must gate every entry point.
let coreInitialised = false;

export async function initCoreServices(): Promise<void> {
  // Idempotency latch. `lucky serve` reaches this through TWO call sites —
  // the main entry (src/index.ts → initServices) and the `serve` action
  // (src/api/server.ts) — both before the HTTP server binds. Without a guard
  // the stack boots twice: every external MCP server spawns a SECOND stdio
  // child (the duplicate "MCP server connected" lines), the first set of
  // clients is orphaned (their stdio children then error on shutdown), and
  // every MCP tool is re-registered with a flood of duplicate-name warnings.
  // The flag flips before the first await so a concurrent re-entry (the two
  // call sites race during `serve`) is also a no-op.
  if (coreInitialised) return;
  coreInitialised = true;

  // 0. Catch-all process event bridge — installed BEFORE any other
  //    init step so an async failure during config/persona/MCP bring-up
  //    still lands a structured record in ~/.lucky/logs/process.log.
  //    Idempotent — safe across the TUI + serve re-entry race.
  installProcessLog();

  // 0b. One-time top-of-screen banner — sets the visual tone for the
  //     boot trail. In animated mode this is the gradient wordmark in
  //     a thin box; in non-TTY / production it collapses to a single
  //     dim line. Must come BEFORE any phase so the very first thing
  //     the user sees is the wordmark, not a lone spinner.
  startup.banner("starting up");

  // 1. Config — ensures ~/.lucky/ exists and seeds the default config.json
  //    on first run.
  loadConfig();

  // 1b. Default session — every lucky process has a "main" session
  //     dir on disk. Created idempotently; without this the
  //     live2d settings window's `personas:current` IPC reads
  //     `~/.lucky/sessions/main/session.json` and crashes with
  //     ENOENT on a fresh install. Cheap (a JSON write only when
  //     the dir doesn't exist), runs before any session-touching
  //     service so subsequent code can assume it.
  if (!await getSession("main")) {
    await createSession("main");
  }

  // 2. Persona + Live2D seeding. Persona stays inline (later steps read
  //    the characters dir); Live2D model extraction is fire-and-forget
  //    — nothing downstream blocks on the model dir, and wrapping it
  //    as a phase gives the boot screen a per-phase unzip animation.
  //    A genuine failure (zip missing / unzip error) throws here so the
  //    phase lands in the catch → red failStrip; the wrapper keeps it
  //    non-fatal (never blocks the rest of init).
  initPersona();
  void startup.phase("live2d", async () => {
    const reason = initDefaultLive2DModel();
    if (reason) throw new Error(reason);
  });

  // 3-5. Independent data services — fire-and-forget. None of them
  //      gate agent readiness: the agent compiles and starts serving
  //      requests with the builtins; filesystem / memory / knowledge
  //      / skills warm up in parallel and reconcile when ready.
  //      Memory no longer blocks on Ollama — it warms up in the
  //      background (see initMemory). Any failure is logged but
  //      must NOT delay or break startup. Each phase renders its own
  //      spinner → ✓/! morph via startup.phase, with sub-rows for the
  //      work that has internal sub-steps (mcp per-server, memory
  //      per-ollama-model, skills per-source-skill).
  const bgPhases: Array<[string, (report: import("@/utils/logger.js").PhaseReporter) => Promise<unknown>]> = [
    ["filesystem", () => initFilesystem("main")],
    ["memory",     (r) => initMemory(r)],
    ["knowledge",  () => initKnowledge()],
    ["skills",     (r) => initDefaultSkills(r)],
  ];
  bgPhases.forEach(([name, fn]) => void startup.phase(name, fn));

  // 5b. External MCP servers connect in the BACKGROUND. A hung/slow stdio
  //     server (npx package download, up to the 30s connect timeout) must
  //     not delay agent readiness. This is safe because callModel re-binds
  //     tools every turn from the live `tools` array — once a server lands
  //     its tools are reconciled in via syncExternalTools and are callable
  //     on the NEXT turn, with no graph recompile. initAgent compiles
  //     immediately with builtins only. Always non-fatal.
  void startup.phase("MCP tools", async (report) => {
    const externalTools = await loadExternalMcpTools(report);
    if (externalTools.length) {
      const { syncExternalTools } = await import("@/agents/tools.js");
      syncExternalTools(externalTools);
    }
    return externalTools.length;
  }, "loading");

  // 6. Compile the agent (LLM + builtins + checkpointer). MCP tools sync in
  //    as their servers connect above. Wrapped in a phase so the user
  //    sees a single spinner instead of a silent pause while the graph
  //    compiles.
  await startup.phase("agent", () => initAgent(), "compiling");

  // 7. Start the cron/task schedulers and wire their triggers to the agent
  //    so jobs actually execute. Without the wiring the scheduler fires but
  //    the trigger callback is null (silent no-op).
  await startup.phase("scheduler", async () => {
    await initCron();
    wireSchedulers();
  }, "wiring");
}

/** Read the scratch session's last assistant message and forward
 *  the result + its `usage_metadata` to the user's real session.
 *  Single source of truth for "result lands in the user-visible
 *  thread" — used by both the cron and task callbacks so the
 *  usage panel sees scheduler-triggered spend with no extra wiring. */
async function propagateResult(userSessionId: string, scratchSessionId: string, result: string) {
  const msgs = await loadFullMessages(scratchSessionId);
  let last: SessionMessage | undefined;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "assistant") { last = msgs[i]; break; }
  const ai = new AIMessage({ content: result, response_metadata: { sourceSessionId: scratchSessionId } });
  if (last && (last.usageTokens || last.inputTokens || last.outputTokens || last.cacheRead || last.cacheWrite)) {
    (ai as any).usage_metadata = {
      total_tokens: last.usageTokens,
      input_tokens: last.inputTokens,
      output_tokens: last.outputTokens,
      input_token_details: {
        ...(last.cacheRead ? { cache_read: last.cacheRead } : {}),
        ...(last.cacheWrite ? { cache_creation: last.cacheWrite } : {}),
      },
    };
  }
  // Log on failure (not silent) — silent catch was masking the case
  // where updateAgentState throws (e.g. checkpoint schema mismatch,
  // uninitialized graph) so propagated messages never landed in the
  // user session and the bug went unnoticed. The thrown error still
  // propagates up to the caller.
  try {
    await updateAgentState(userSessionId, { messages: [ai] });
  } catch (e: any) {
    log.error({ err: e?.message ?? String(e), userSessionId, scratchSessionId }, "propagateResult: updateAgentState failed");
    throw e;
  }
  return {
    text: result,
    assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
    usage: last ? { input: last.inputTokens, output: last.outputTokens } : undefined,
  };
}

/** Register the agent executor for cron + task triggers and recover any jobs
 *  interrupted by a previous crash. Runs once at the end of core init. */
function wireSchedulers(): void {
  setCronCallback(async (job) => {
    // 1. Ensure scratch session + reset → every fire starts from a
    //    clean checkpoint so context never accumulates across runs.
    if (!await getSession(job.id)) await createSession(job.id);
    else await resetSession(job.id);

    // 2. Run on scratch, capture timing + error for the history record.
    //    invoke internally catches exceptions and returns "Error: ..." as
    //    a string (agents/index.ts:251), so the try/catch here only
    //    handles synchronous throws — agent-side errors come back as a
    //    result string and we have to detect them by prefix.
    const start = Date.now();
    let result = "", err: string | undefined, ok = true;
    try {
      result = await invoke(job.task, { sessionId: job.id, unattended: true }) as string;
      if (result.startsWith("Error: ")) {
        ok = false; err = result;
      }
    } catch (e: any) {
      ok = false; err = e?.message ?? String(e); throw e;
    } finally {
      // 3. Append the run record (awaited — the runOnce cleanup that
      //    runs right after this callback returns unlinks the history
      //    file, so we must finish the write first to avoid a race
      //    where the unlink lands mid-append).
      const usage = await loadFullMessages(job.id).then((msgs) => {
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "assistant") return { input: msgs[i].inputTokens, output: msgs[i].outputTokens };
        return undefined;
      }).catch(() => undefined);
      await appendCronRun(job.id, { ts: start, durationMs: Date.now() - start, ok, error: err, result: ok ? result : undefined, usage }).catch((e) => log.error({ err: String(e), jobId: job.id }, "appendCronRun failed"));
    }

    // 4. Propagate (with usage_metadata) to the user session and dispatch.
    const propagated = await propagateResult(job.sessionId, job.id, ok ? result : (err ?? "(no result)"));
    dispatch(EVENTS.CRON_RESULT, {
      text: propagated.text,
      sessionId: job.sessionId,
      assistantMsg: propagated.assistantMsg,
    });
    return result;
  });

  setTaskExecutor(async (task) => {
    // Tasks keep their scratch between runs (recoverStaleTasks can
    // resume a crashed task from its existing checkpoint) — no reset.
    if (!await getSession(task.id)) await createSession(task.id);
    const result = await invoke(task.description || task.name, { sessionId: task.id, unattended: true }) as string;
    const propagated = await propagateResult(task.sessionId, task.id, result);
    dispatch(EVENTS.TASK_RESULT, {
      text: propagated.text,
      sessionId: task.sessionId,
      taskId: task.id,
      assistantMsg: propagated.assistantMsg,
    });
    return result;
  });

  recoverStaleTasks();
}
