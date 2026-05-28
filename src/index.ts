import { loadConfig, ensureLuckyDir, getLuckyDir } from "./config/index.js";
import { existsSync, mkdirSync } from "fs";
import { join } from "path";

const luckyDir = getLuckyDir();

// Ensure ~/.lucky directory structure
const DIRS = [
  luckyDir,
  join(luckyDir, "memories"),
  join(luckyDir, "memories", "vector_store"),
  join(luckyDir, "workspaces"),
  join(luckyDir, "workspaces", "state"),
  join(luckyDir, "workspaces", "git"),
  join(luckyDir, "skills"),
  join(luckyDir, "cron"),
  join(luckyDir, "tasks"),
  join(luckyDir, "knowledge"),
  join(luckyDir, "knowledge", "vector_store"),
  join(luckyDir, "logs"),
];

for (const dir of DIRS) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

// Load and validate config
const config = loadConfig();
console.log(`Loaded config for model: ${config.models.default}`);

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
    const { initFilesystem } = await import("./services/filesystem.js");
    await initFilesystem("main");
    console.log("Filesystem (memfs) initialized");
  } catch (e: any) { console.log("Filesystem:", e.message); }

  // Sandbox created on-demand when code execution is needed
}

// Start
const args = process.argv.slice(2);

if (args.length === 0) {
  // TUI mode
  initServices().then(() => {
    import("./tui/index.js").then(({ startTUI }) => startTUI());
  });
} else {
  // CLI mode
  import("./cli/index.js").then(({ default: program }) => {
    program.parse(process.argv);
  });
}
