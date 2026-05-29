import { loadConfig, getLuckyDir } from "./config/index.js";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

const luckyDir = getLuckyDir();

// Ensure ~/.lucky directory structure
const DIRS = [
  luckyDir,
  join(luckyDir, "workspaces"),
  join(luckyDir, "workspaces", "memory"),
  join(luckyDir, "workspaces", "memory", "vector_store"),
  join(luckyDir, "workspaces", "skills"),
  join(luckyDir, "cron"),
  join(luckyDir, "tasks"),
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
  // Init memory (Mem0/Vectra)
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

  // Init cron jobs
  try {
    const { initCron } = await import("./services/cron.js");
    await initCron();
    console.log("Cron initialized");
  } catch (e: any) { console.log("Cron:", e.message); }

  // Init filesystem (memfs)
  try {
    const { initAgent } = await import("./agents/index.js");
    await initAgent();
    console.log("Agent initialized");
  } catch (e: any) { console.log("Agent:", e.message); }

  try {
    const { initFilesystem } = await import("./services/filesystem.js");
    await initFilesystem("main");
    console.log("Filesystem (memfs) initialized");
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
