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
    import("./tui/index.js").then(({ startTUI }) => startTUI(tuiSession));
  });
} else {
  // CLI mode
  import("./cli/index.js").then(async ({ default: program }) => {
    await program.parseAsync(process.argv);
    process.exit(0);
  });
}
