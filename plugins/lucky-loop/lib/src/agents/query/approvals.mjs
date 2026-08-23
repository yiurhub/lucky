import { computeApprovalDiff } from "../graph/approval.mjs";
import "../graph/index.mjs";
import { applyPermissionUpdates, evaluateToolApproval, extractBashPrefix, getAcceptEditsBashVerdict } from "../../utils/permissions/match.mjs";
import "../../utils/permissions/index.mjs";
import { toolMeta } from "../core/tool.mjs";
import "../core/tool-registry.mjs";
import "../core/mode-store.mjs";
import "@langchain/core/messages";
import "crypto";
//#region src/agents/query/approvals.ts
/** Build the `pendingApprovals` list from an AI response's tool calls:
*  unattended skips; an `ask` in the batch defers entirely (the ask tool
*  fires its own interrupt inside the tools loop). Each interactive call is
*  classified by `evaluateToolApproval` — allow/deny auto-resolve, prompt
*  surfaces here with a precomputed diff. */
async function buildPendingApprovals(response, unattended) {
	const toolCalls = response.tool_calls;
	if (!toolCalls?.length || unattended) return [];
	if (toolCalls.some((tc) => tc.name === "ask")) return [];
	const pending = [];
	for (const tc of toolCalls) {
		const meta = toolMeta[tc.name];
		if (meta?.interactive !== "tool_approval") continue;
		const verdict = evaluateToolApproval(tc.name, tc.args ?? {});
		if (verdict.verdict === "allow" || verdict.verdict === "deny") continue;
		const genericReason = `${tc.name} requires approval`;
		pending.push({
			toolCallId: tc.id,
			toolName: tc.name,
			args: tc.args ?? {},
			riskLevel: meta?.riskLevel ?? "medium",
			reason: verdict.reason === genericReason ? "" : verdict.reason,
			diff: await computeApprovalDiff(tc.name, tc.args ?? {}),
			canAlwaysAllow: meta?.alwaysAllow !== false
		});
	}
	return pending;
}
/** Mode-aware split: bypass auto-allows all; accept-edits auto-allows mutating
*  tools (+ a tight bash whitelist) and prompts the rest. Returns the subset
*  that still needs a human, plus the toolCallIds auto-approved inline. */
function partitionByMode(approvals, mode) {
	if (mode === "bypass-permissions") return {
		toPrompt: [],
		autoApproved: approvals.map((a) => a.toolCallId)
	};
	if (mode === "accept-edits") {
		const isAuto = (a) => {
			if (toolMeta[a.toolName]?.mutates === true) return true;
			if (a.toolName === "bash" && typeof a.args?.command === "string") return getAcceptEditsBashVerdict(a.args.command) === "allow";
			return false;
		};
		const auto = approvals.filter(isAuto);
		return {
			toPrompt: approvals.filter((a) => !isAuto(a)),
			autoApproved: auto.map((a) => a.toolCallId)
		};
	}
	return {
		toPrompt: approvals,
		autoApproved: []
	};
}
/** accept-session: persist a CC-parity allow rule so the next similar call
*  auto-allows. Bash rules key on the command prefix; other tools get a
*  whole-tool allow. */
function applyAcceptSession(app, destination) {
	const ruleValue = app.toolName === "bash" && typeof app.args?.command === "string" ? {
		toolName: app.toolName,
		ruleContent: extractBashPrefix(app.args.command)
	} : { toolName: app.toolName };
	applyPermissionUpdates([{
		type: "addRules",
		destination: destination ?? "localSettings",
		rules: [ruleValue],
		behavior: "allow"
	}]);
}
//#endregion
export { applyAcceptSession, buildPendingApprovals, partitionByMode };
