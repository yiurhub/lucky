//#region src/agents/core/registry.ts
const agents = /* @__PURE__ */ new Map();
function getAgent(name) {
	return agents.get(name);
}
/** Every agent, main pinned to the top then most-recently-active first.
*  main is the user's primary session and the default landing agent, so it
*  stays anchored at row 0 regardless of activity; the rest mirror OWUI's
*  "newest activity first" chat ordering by lastActiveAt. This is the wire
*  order served by GET /agents — the renderer trusts it verbatim. Other
*  callers (turn.ts name set, namespace.ts sessionId set) are order-
*  insensitive, so the canonical order is safe for them too. */
function listAgents() {
	return [...agents.values()].sort((a, b) => {
		if (a.name === "main") return -1;
		if (b.name === "main") return 1;
		return b.lastActiveAt - a.lastActiveAt;
	});
}
function setAgentStatus(name, status) {
	const a = agents.get(name);
	if (!a) return;
	a.status = status;
	a.lastActiveAt = Date.now();
}
/** Update the agent's CC AgentSummary progress summary (cleared on idle).
*  No-op for an unknown agent. */
function setAgentSummary(name, summary) {
	const a = agents.get(name);
	if (!a) return;
	a.summary = summary;
	a.lastActiveAt = Date.now();
}
function queueCommand(name, message) {
	const a = agents.get(name);
	if (!a) return false;
	a.pendingCommand = message;
	a.lastActiveAt = Date.now();
	return true;
}
function consumeCommand(name) {
	const a = agents.get(name);
	if (!a?.pendingCommand) return void 0;
	const msg = a.pendingCommand;
	a.pendingCommand = void 0;
	return msg;
}
/** Find the agent owning a session (the registry key is name; the chat route
*  and CLI proxy address sessions). Used by the ACP branch to locate the
*  agent record + spawn spec from a sessionId. */
function findAgentBySession(sessionId) {
	for (const a of agents.values()) if (a.sessionId === sessionId) return a;
}
//#endregion
export { consumeCommand, findAgentBySession, getAgent, listAgents, queueCommand, setAgentStatus, setAgentSummary };
