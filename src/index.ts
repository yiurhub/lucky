import { execSync } from "node:child_process";

// Windows console defaults to the system code page (GBK/936 on Chinese
// Windows); Node writes UTF-8, so non-ASCII output — status banners,
// Chinese logs, ✓/🟢 glyphs — renders as mojibake. Force the console to
// UTF-8 once at startup so TUI/CLI/serve all print correctly. execSync
// runs the command through cmd.exe, so the internal `chcp` is available;
// it shares our process's console, so the code-page change sticks for us.
// Mirrors the per-child-process `chcp 65001` prefix the bash tool applies.
if (process.platform === "win32") {
  try { execSync("chcp 65001", { stdio: "ignore" }); } catch {}
}

// Entry point. All backing services — config, data dirs, persona, model,
// memory, knowledge, skills, external MCP tools, agent, cron/task wiring —
// live in initCoreServices() and are shared with the HTTP API server
// (src/api/server.ts). Nothing entry-point-specific runs here for the MCP
// layer: external MCP tools load inside initCoreServices() so both the TUI
// and the API agent see them.
async function initServices() {
  try {
    const { initCoreServices } = await import("./services/bootstrap.js");
    await initCoreServices();
  } catch (e: any) { console.log("Core:", e.message); }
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
    import("./agents/checkpoint.js").then(({ startBackgroundMaintenance }) => startBackgroundMaintenance());
    import("./tui/index.js").then(({ startTUI }) => startTUI(tuiSession));
  });
} else {
  // CLI mode — init core services too so commands that depend on the
  // agent / checkpoint (e.g. `compact`) work without a running server.
  initServices().then(() => {
    import("./cli/index.js").then(async ({ default: program }) => {
      await program.parseAsync(process.argv);
      process.exit(0);
    });
  });
}
