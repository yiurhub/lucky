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
import { installProcessLog } from "@/utils/logger.js";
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
import { initCron, setCronCallback } from "./cron.js";
import { setTaskExecutor, recoverStaleTasks } from "./task.js";
import { dispatch, EVENTS } from "./events.js";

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
  if (!getSession("main")) {
    createSession("main");
  }

  // 2. Per-session git history store (file versioning).
  await initFilesystem("main");

  // 3. Seed default persona + model from built-in defaults. Must be on disk
  //    before the agent reads the persona prompt and before the frontend
  //    loads the model.
  initPersona();
  initDefaultLive2DModel();

  // 4. Memory store used by the agent prompt.
  await initMemory();

  // 5. Knowledge docs + skills — both are read from disk into the agent
  //    system prompt on every invoke, so they must exist or the prompt is
  //    missing context and abilities.
  await initKnowledge();
  await initDefaultSkills();

  // 5b. Connect to user-configured external MCP servers and register their
  //     tools BEFORE initAgent() compiles the graph — bindTools/ToolNode read
  //     the tools array at compile time, so this is the seam. Always non-fatal:
  //     a missing/broken MCP setup must not block the agent.
  try {
    const externalTools = await loadExternalMcpTools();
    if (externalTools.length) {
      const { registerExternalTools } = await import("@/agents/tools.js");
      const added = registerExternalTools(externalTools);
      console.log(`✓ MCP: registered ${added} external tool(s)`);
    }
  } catch (e: any) {
    console.log(`MCP client init skipped: ${e.message}`);
  }

  // 6. Compile the agent (LLM + tools + checkpointer).
  await initAgent();

  // 7. Start the cron/task schedulers and wire their triggers to the agent
  //    so jobs actually execute. Without the wiring the scheduler fires but
  //    the trigger callback is null (silent no-op).
  await initCron();
  wireSchedulers();
}

/** Register the agent executor for cron + task triggers and recover any jobs
 *  interrupted by a previous crash. Runs once at the end of core init. */
function wireSchedulers(): void {
  setCronCallback(async (job) => {
    if (!getSession(job.id)) createSession(job.id);
    const result = await invoke(job.task, { sessionId: job.id, unattended: true }) as string;
    // No [Cron: name] prefix — the event name IS the categorization
    // (every consumer knows it's a cron:result). Both live2d and the TUI
    // get clean text.
    updateAgentState(job.sessionId, { messages: [
      new AIMessage({ content: result, response_metadata: { sourceSessionId: job.id } }),
    ] }).catch(() => {});
    // Unified EVENTS dispatch: every event the bus fires reaches
    // live2d via the /events SSE stream. `text` is the flat string every
    // consumer wants; `assistantMsg` is the rich shape for backends that
    // splice the result into chat history.
    dispatch(EVENTS.CRON_RESULT, {
      text: result,
      sessionId: job.sessionId,
      assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
    });
    return result;
  });

  setTaskExecutor(async (task) => {
    if (!getSession(task.id)) createSession(task.id);
    const result = await invoke(task.description || task.name, { sessionId: task.id, unattended: true }) as string;
    updateAgentState(task.sessionId, { messages: [
      new AIMessage({ content: result, response_metadata: { sourceSessionId: task.id } }),
    ]}).catch(() => {});
    dispatch(EVENTS.TASK_RESULT, {
      text: result,
      sessionId: task.sessionId,
      taskId: task.id,
      assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
    });
    return result;
  });

  recoverStaleTasks();
}
