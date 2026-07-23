/** `lucky init` — one-time install-time warm-up. Synchronously runs the
 *  init steps (config, permissions, session, persona, main agent
 *  registration), then blocks until every async boot phase settles. On
 *  fresh installs this also doubles as the "create ~/.lucky/" first-run
 *  path: loadConfig() inside initOnce() ensures the root exists and
 *  seeds config.json before we return. Exit code 0 = ready, 1 = failed.
 *  Equivalent to CC `claude --init` / Hermes `hermes init`. */
import { Command } from "commander";
import { installProcessLog } from "@/utils/logger.js";
import { initAndWait } from "@/entrypoints/init.js";
import { getBootState } from "@/services/bootstrap/state.js";

export function createInitCommand(): Command {
  return new Command("init")
    .description("Run one-time install-time init (config + persona + main session) and wait for all background phases to settle. Safe to re-run.")
    .option("--json", "print the boot state as JSON instead of a human-readable table")
    .action(async (opts: { json?: boolean }) => {
      installProcessLog();
      const code = await initAndWait();
      const state = getBootState();
      if (opts.json) {
        console.log(JSON.stringify(state, null, 2));
      } else {
        const ps = Object.values(state.phases);
        if (ps.length === 0) {
          console.log("No boot phases registered.");
        } else {
          const w = Math.max(...ps.map((p) => p.name.length));
          for (const p of ps) {
            const tag = p.status === "ready" ? "✓" : p.status === "failed" ? "✗" : p.status === "running" ? "…" : "·";
            console.log(`  ${tag} ${p.name.padEnd(w)}  ${p.status}${p.detail ? ` — ${p.detail}` : ""}${p.error ? `\n      ${p.error}` : ""}`);
          }
        }
        console.log(state.status === "failed" ? "\nInit FAILED — see above." : "\nInit complete.");
      }
      process.exit(code);
    });
}