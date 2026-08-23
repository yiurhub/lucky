//#region src/agents/coordinator/team/roster.ts
/** Build the roster for a given self agent. Excludes self so the leader
*  doesn't dispatch to itself. */
async function buildRoster(selfName, getPeers) {
	return getPeers().filter((a) => a.name !== selfName).map((a) => ({
		name: a.name,
		description: a.description,
		source: "registry"
	}));
}
/** Render the `<team>` XML block (CC parity). Returns empty string when
*  there's nothing to advertise - caller skips the section. */
function renderRosterBlock(entries) {
	if (!entries.length) return "";
	return "<team>\nRegistered agents you can dispatch focused work to via the `subagent(name, prompt)` tool. Each runs in its own session and its reply returns to you as the tool result - pick the specialist that fits, or fan out to several in one call with `name=[\"a\",\"b\"]` and a parallel `prompt` array. When the user addresses a message to `@name`, route it to that agent with `subagent(name, prompt)` and then continue from its reply. For asynchronous messaging - telling a peer something without waiting for its reply inline - use `send_message(name, message)` instead; the peer runs in the background and its reply lands in your thread as a system message when it finishes. Synthesize the final answer yourself from each peer's reply - don't delegate understanding by re-dispatching the synthesis step; you own the conclusion.\n" + entries.map((e) => `- @${e.name}${e.description ? ` - ${e.description}` : ""}`).join("\n") + "\n</team>";
}
//#endregion
export { buildRoster, renderRosterBlock };
