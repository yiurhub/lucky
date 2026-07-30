import { execSync, spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import type { AgentMode } from "./agents/core/state.js";

// Windows console defaults to the system code page (GBK/936 on Chinese
// Windows); Node writes UTF-8, so non-ASCII output — status banners,
// Chinese logs, ✓/🟢 glyphs — renders as mojibake. Force the console to
// UTF-8 once at startup so TUI/CLI/serve all print correctly. execSync
// runs the command through cmd.exe, so the internal `chcp` is available;
// it shares our process's console, so the code-page change sticks for us.
// Bash child processes inherit this console code-page change; no per-child
// chcp prefix is needed (the bash tool spawns Git Bash directly).
if (process.platform === "win32") {
  try { execSync("chcp 65001", { stdio: "ignore" }); } catch {}
  setConsoleIcon();
}

/** Best-effort: stamp the backend's console window with the app icon.
 *  Node exposes no API to set the console icon, so we shell out to a
 *  PowerShell helper that P/Invokes the Win32 calls (GetConsoleWindow +
 *  LoadImageW + SendMessage WM_SETICON). The child attaches to this
 *  process's console, so its GetConsoleWindow returns our window. Spawned
 *  stdio-ignored and never awaited — Add-Type's csc compile is slow, and a
 *  cosmetic icon must never gate startup. */
function setConsoleIcon(): void {
  try {
    const ps1 = fileURLToPath(new URL("../scripts/set-console-icon.ps1", import.meta.url));
    const ico = fileURLToPath(new URL("../public/favicon.ico", import.meta.url));
    const child = spawn("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", ps1, "-Path", ico,
    ], { stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // cosmetic — never affect startup
  }
}

// Bump libuv's thread pool so fs/dns/crypto parallelism matches the host.
// Default size 4 starves any host with >4 cores during burst I/O (parallel
// session checkpoints, parallel persona reads). Setting before any fs/dns
// import is essential — the value is captured at module-load time.
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(Math.max(4, availableParallelism()));
}

// Entry point. All backing services — config, data dirs, persona, model,
// memory, knowledge, skills, external MCP tools, agent, cron/task wiring —
// live in initCoreServices() and are shared with the HTTP API server
// (src/api/server.ts). Nothing entry-point-specific runs here for the MCP
// layer: external MCP tools load inside initCoreServices() so both the TUI
// and the API agent see them.
/** Map a --permission-mode token (kebab or camelCase, CC's vocabulary) to
 *  the internal AgentMode union. Unknown → null (caller warns). */
function normalizePermissionMode(raw: string): AgentMode | null {
  const m = raw.toLowerCase().replace(/[_\s]/g, "-");
  if (["bypasspermissions", "bypass-permissions", "dangerously-skip-permissions"].includes(m)) return "bypass-permissions";
  if (["acceptedits", "accept-edits"].includes(m)) return "accept-edits";
  if (m === "plan") return "plan";
  if (m === "default") return "default";
  return null;
}

async function initServices() {
  try {
    const { initCoreServices } = await import("./services/bootstrap/bootstrap.js");
    await initCoreServices();
    // Precedence (Claude Code parity): --dangerously-skip-permissions beats
    // --permission-mode. Applied for both TUI and CLI/serve entry points.
    const { setMode } = await import("./agents/core/mode-store.js");
    if (dangerouslySkipPermissions) setMode("bypass-permissions");
    else if (permissionMode) setMode(permissionMode);
  } catch (e: any) { console.log("Core:", e.message); }
}

// Start
const args = process.argv.slice(2);

// --dangerously-skip-permissions (Claude Code parity): start the process
// in bypass-permissions mode. Read globally here; initServices() applies
// it. Lives outside the TUI/CLI branch so it covers BOTH entry points.
const DANGER_FLAGS = new Set(["--dangerously-skip-permissions"]);
const dangerouslySkipPermissions = args.some((a) => DANGER_FLAGS.has(a));

// --permission-mode <mode> (Claude Code parity): default|plan|acceptEdits|
// bypassPermissions. --dangerously-skip-permissions takes precedence.
let permissionMode: AgentMode | null = null;
{
  const i = args.findIndex((a) => a === "--permission-mode" || a.startsWith("--permission-mode="));
  if (i !== -1) {
    const raw = args[i].startsWith("--permission-mode=") ? args[i].slice("--permission-mode=".length) : args[i + 1];
    if (raw) {
      permissionMode = normalizePermissionMode(raw);
      if (!permissionMode) console.log(`Unknown --permission-mode "${raw}" (expected default|plan|acceptEdits|bypassPermissions)`);
    }
  }
}

// Parse -s/--session flag for TUI mode
let tuiSession = "main";
const sIdx = args.indexOf("-s");
if (sIdx !== -1 && args[sIdx + 1]) {
  tuiSession = args[sIdx + 1];
} else {
  const sLong = args.indexOf("--session");
  if (sLong !== -1 && args[sLong + 1]) tuiSession = args[sLong + 1];
}

// TUI vs CLI dispatcher. Strip the "non-substantive" flags (the session
// pair + the permission flag, including the session id VALUE that follows
// -s/--session) — whatever remains is a subcommand token for commander.
// Empty remainder → TUI (covers bare `lucky`, `lucky -s x`, and
// `lucky --dangerously-skip-permissions [-s x]`); anything else → CLI.
const substantive = args.filter((a, i) => {
  if (DANGER_FLAGS.has(a)) return false;
  if (a === "--permission-mode" || a.startsWith("--permission-mode=")) return false;
  if (a === "-s" || a === "--session") return false;
  const prev = args[i - 1];
  if (prev === "-s" || prev === "--session") return false;
  if (prev === "--permission-mode") return false;
  return true;
});

process.title = "Lucky";

if (substantive.length === 0) {
  // TUI mode
  initServices().then(() => {
    import("./tui/index.js").then(({ startTUI }) => startTUI(tuiSession).catch(() => {}));
  });
} else {
  // CLI mode — init core services too so commands that depend on the
  // agent / checkpoint (e.g. `compact`) work without a running server.
  import("./cli/index.js").then(async ({ default: program }) => {
    await program.parseAsync(process.argv);
    process.exit(0);
  });
}
