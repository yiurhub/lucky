/** Team coordinator — single source for the `<team>` roster block in the
 *  system prompt. Wires the plugin-agent registry into the prompt template
 *  so hot-reloading a plugin's `agents:` block refreshes the next prompt. */
import { buildRoster, renderRosterBlock, setPluginAgents, getPluginAgents, type RosterEntry } from "./roster.js";
export { buildRoster, renderRosterBlock, setPluginAgents, getPluginAgents, type RosterEntry };

/** Best-effort wire-up: import the plugin agents module lazily and mirror
 *  its roster into our cache so prompt assembly picks it up. Safe to call
 *  repeatedly (idempotent). */
let _wired = false;
export async function wireTeamRoster(): Promise<void> {
  if (_wired) return;
  _wired = true;
  try {
    const m = await import("@/services/plugins/agents.js");
    setPluginAgents(m.getPluginAgents?.() ?? []);
    const original = m.getPluginAgents;
    if (original && !("_patched" in original)) {
      (original as any)._patched = true;
      (m as any).getPluginAgents = () => { getPluginAgents(); setPluginAgents(m.getPluginAgents?.() ?? []); return getPluginAgents(); };
    }
  } catch { /* plugin module not ready yet — retry next turn */ }
}