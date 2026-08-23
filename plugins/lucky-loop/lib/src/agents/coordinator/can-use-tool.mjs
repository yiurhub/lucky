import { resolveCanUseTool } from "../../utils/permissions/use-can-use-tool.mjs";
//#region src/agents/coordinator/can-use-tool.ts
/** canUseTool hook — the single decision point every interactive tool call
*  routes through (CC `canUseTool` parity). Resolution order:
*    2. In-process `useCanUseTool` hooks (settings/agent-spec level)
*    3. Built-in matcher (`evaluateToolApproval`)
*  P3 ships the full chain; future P work can add telemetry / audit. */
async function canUseTool(toolName, args, ctx) {
	const v = await resolveCanUseTool(toolName, args, {
		sessionId: ctx.sessionId,
		agentName: ctx.agentName,
		cwd: ctx.cwd,
		signal: ctx.signal
	});
	return {
		behavior: v.behavior,
		reason: v.reason,
		via: v.via === "hook" ? "use-can-use-tool" : "matcher"
	};
}
//#endregion
export { canUseTool };
