import { loadConfig, getLuckyDir } from "./config/index.js";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

const luckyDir = getLuckyDir();

// Ensure ~/.lucky directory structure
const DIRS = [
  luckyDir,
  join(luckyDir, "workspaces"),
  join(luckyDir, "workspaces", "memory"),
  join(luckyDir, "workspaces", "skills"),
  join(luckyDir, "tasks"),
  join(luckyDir, "cron"),
  join(luckyDir, "knowledge"),
  join(luckyDir, "logs"),
  join(luckyDir, "file-history"),
];

for (const dir of DIRS) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

// Load and validate config
const config = loadConfig();
console.log(`Loaded config for model: ${config.defaults.model.primary}`);

// Initialize services
async function initServices() {
  // Init memory (NeoMemory)
  try {
    const { initMemory } = await import("./services/memory.js");
    await initMemory();
    console.log("Memory initialized");
  } catch (e: any) { console.log("Memory:", e.message); }

  // Init knowledge base
  try {
    const { initKnowledge } = await import("./services/knowledge.js");
    await initKnowledge();
    console.log("Knowledge base initialized");
  } catch (e: any) { console.log("Knowledge:", e.message); }

  // Init default skills (auto-download skill-creator if not installed)
  try {
    const { initDefaultSkills } = await import("./services/skill.js");
    await initDefaultSkills();
  } catch (e: any) { console.log("Default skills:", e.message); }

  // Init agent first (cron depends on LangGraph agent)
  try {
    const { initAgent } = await import("./agents/index.js");
    await initAgent();
    console.log("Agent initialized");

    // Wire cron triggers → LangGraph agent execution
    const { initCron, setCronCallback } = await import("./services/cron.js");
    const { setTaskExecutor, recoverStaleTasks } = await import("./services/task.js");
    const { bus, EVENTS } = await import("./services/events.js");
    setCronCallback(async (job) => {
      const { invoke } = await import("./agents/index.js");
      const { addMemory } = await import("./services/memory.js");
      const { createSession, getSession } = await import("./services/session.js");
      // Run cron in isolated session (job.id = cron_<uuid>)
      if (!getSession(job.id)) createSession(job.id);
      const result = await invoke(job.task, { sessionId: job.id }) as string;
      // Save to NeoMemory with cron type metadata for filtering
      await addMemory(job.sessionId, result, { source: "cron", jobName: job.name, jobId: job.id } as any).catch(() => {});
      // Emit to TUI (in-memory only — checkpoint in job.id has the full state)
      const ts = new Date().toLocaleString();
      bus.emit(EVENTS.CRON_RESULT, {
        sessionId: job.sessionId,
        userMsg: { id: crypto.randomUUID(), role: "user" as const, content: `[定时任务: ${job.name} | ${ts}] ${job.task}` },
        assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
      });
      return result;
    });

    // Wire task executor — same pattern as cron (isolated session, results appended to target)
    setTaskExecutor(async (task) => {
      const { invoke } = await import("./agents/index.js");
      const { addMemory } = await import("./services/memory.js");
      const { createSession, getSession } = await import("./services/session.js");
      // Execute task in isolated session to avoid message race with user chat
      const execSid = `task.${task.id}`;
      if (!getSession(execSid)) createSession(execSid);
      const result = await invoke(task.description || task.name, { sessionId: execSid }) as string;
      // Save to NeoMemory
      await addMemory(task.sessionId, result, { source: "task", taskName: task.name, taskId: task.id } as any).catch(() => {});
      // Emit to TUI (in-memory only — checkpoint in execSid has the full state)
      const ts = new Date().toLocaleString();
      bus.emit(EVENTS.TASK_RESULT, {
        sessionId: task.sessionId,
        taskId: task.id,
        userMsg: { id: crypto.randomUUID(), role: "user" as const, content: `[Task: ${task.name} | ${ts}]` },
        assistantMsg: { id: crypto.randomUUID(), role: "assistant" as const, content: result },
      });
      return result;
    });
    await initCron();
    recoverStaleTasks();
    console.log("Cron initialized");
    console.log("Task recovery complete");
  } catch (e: any) { console.log("Cron:", e.message); }

  try {
    const { initFilesystem } = await import("./services/filesystem.js");
    await initFilesystem("main");
    console.log("Filesystem initialized");
  } catch (e: any) { console.log("Filesystem:", e.message); }

  // Start MCP server (FastMCP)
  try {
    const { startMCPServer } = await import("./mcp/server.js");
    await startMCPServer();
    console.log("MCP server started");
  } catch (e: any) { console.log("MCP:", e.message); }
}

// Start
const args = process.argv.slice(2);

// Parse -s/--session flag for TUI mode
let tuiSession = "main";
const sIdx = args.indexOf("-s");
if (sIdx !== -1 && args[sIdx + 1]) {
  tuiSession = args[sIdx + 1];
} else {
  const sLong = args.indexOf("--session");
  if (sLong !== -1 && args[sLong + 1]) tuiSession = args[sLong + 1];
}

if (args.length === 0 || (args.length === 2 && sIdx !== -1) || (args.length === 2 && args.indexOf("--session") !== -1)) {
  // TUI mode
  initServices().then(() => {
    import("./tui/index.js").then(({ startTUI }) => startTUI(tuiSession));
  });
} else {
  // CLI mode
  import("./cli/index.js").then(({ default: program }) => {
    program.parse(process.argv);
  });
}
