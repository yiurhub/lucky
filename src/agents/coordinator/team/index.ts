/** Team coordinator — single source for the `<team>` roster block in the
 *  system prompt. Wires the plugin-agent registry into the prompt template
 *  so hot-reloading a plugin's `agents:` block refreshes the next prompt. */
import { buildRoster, renderRosterBlock, setPluginAgents, getPluginAgents, type RosterEntry } from "./roster.js";
export { buildRoster, renderRosterBlock, setPluginAgents, getPluginAgents, type RosterEntry };

/** Plugin agents are read LIVE by `buildRoster` (it imports `getPluginAgents`
 *  from the plugin module on every call), so no cache mirror is needed. The
 *  previous body monkey-patched `m.getPluginAgents` to call itself → stack
 *  overflow that buildRoster's own try/catch swallowed, silently dropping
 *  plugin agents from the <team> roster after the first turn. Kept as a
 *  stable no-op so the prompt-assembly call site is unaffected. */
export async function wireTeamRoster(): Promise<void> {}