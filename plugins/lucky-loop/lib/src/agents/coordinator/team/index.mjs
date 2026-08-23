import { buildRoster, renderRosterBlock } from "./roster.mjs";
//#region src/agents/coordinator/team/index.ts
/** Team coordinator - single source for the `<team>` roster block in the
*  system prompt. The roster is read live from the agent registry on every
*  prompt assembly. */
/** Kept as a stable no-op so the prompt-assembly call site is unaffected. */
async function wireTeamRoster() {}
//#endregion
export { buildRoster, renderRosterBlock, wireTeamRoster };
