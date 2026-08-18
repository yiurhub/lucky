/** Team coordinator - single source for the `<team>` roster block in the
 *  system prompt. The roster is read live from the agent registry on every
 *  prompt assembly. */
import { buildRoster, renderRosterBlock, type RosterEntry } from "./roster.js";
export { buildRoster, renderRosterBlock, type RosterEntry };

/** Kept as a stable no-op so the prompt-assembly call site is unaffected. */
export async function wireTeamRoster(): Promise<void> {}
