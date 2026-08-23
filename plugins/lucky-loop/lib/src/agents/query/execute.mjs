import { computeApprovalDiff } from "../graph/approval.mjs";
import { evaluateToolApproval } from "../../utils/permissions/match.mjs";
import "../../utils/permissions/index.mjs";
import "../core/state.mjs";
import { toolMeta } from "../core/tool.mjs";
import { tools } from "../core/tool-registry.mjs";
import { park } from "./suspended.mjs";
import { getModeSnapshot, setMode } from "../core/mode-store.mjs";
import { ToolMessage } from "@langchain/core/messages";
import { randomUUID } from "crypto";
//#region src/agents/query/execute.ts
/** Tools execution (the rewritten tools node). `ask` and `exit_plan_mode`
*  are special-cased because their bodies used to call LangGraph
*  `interrupt()` — that can't be replayed outside the graph, so the loop
*  owns their interrupt + result formatting directly. Every other tool
*  runs via `.invoke()`; a `prompt`-verdict interactive call in default
*  mode parks for an in-tool approval (CC `canUseTool` parity). Whether the
*  park surfaces as a stream interrupt (interactive chat) or as an
*  approval-required bus event the TUI/live2d render (subagent / cron / task
*  — CC's sync-sub-agent approval bubbling) is decided by the stream driver
*  (`pipeTurn`'s inlineParks mode), not here. */
async function* executeTools(state, opts) {
	const extraTools = opts.extraTools ?? [];
	const toolMap = /* @__PURE__ */ new Map();
	for (const t of tools) toolMap.set(t.name, t);
	for (const t of extraTools) toolMap.set(t.name, t);
	const msgs = Array.isArray(state.messages) ? state.messages : [];
	const calls = msgs[msgs.length - 1]?.tool_calls ?? [];
	if (calls.length === 0) return [];
	const sid = state.sessionId || opts.sessionId || "main";
	const rejectedMap = new Map((state.metadata?.rejectedToolCalls ?? []).map((r) => [r.toolCallId, r.feedback ?? ""]));
	const subChunks = [];
	const toolConfig = {
		configurable: {
			sessionId: sid,
			thread_id: sid,
			cwd: opts.cwd,
			mode: opts.mode,
			agentName: opts.agentName,
			onChunk: (c) => {
				subChunks.push(c);
			}
		},
		signal: opts.signal
	};
	const out = [];
	for (const call of calls) {
		const tool = toolMap.get(call.name);
		const toolCallId = call.id || (call.id = `tc_${randomUUID()}`);
		if (call.name === "ask") {
			const qs = Array.isArray(call.args?.questions) ? call.args.questions : [];
			const { promise, signal } = park([{
				toolCallId: "ask",
				toolName: "ask",
				args: { questions: qs },
				riskLevel: "low",
				reason: qs[0]?.question ?? ""
			}]);
			yield signal;
			const answers = (await promise)?.answers ?? {};
			const body = qs.map((q) => {
				const a = answers[q.question];
				return a != null && a !== "" ? `"${q.question}"\n  "${a}"` : `"${q.question}"\n  (no answer)`;
			}).join("\n");
			out.push(new ToolMessage({
				content: body,
				name: call.name,
				tool_call_id: toolCallId
			}));
			continue;
		}
		if (call.name === "exit_plan_mode") {
			const { getPlan, getPlanFilePath } = await import("../../utils/plans.mjs");
			const planFile = getPlanFilePath(sid);
			const plan = await getPlan(sid) ?? "";
			const { promise, signal } = park([{
				toolCallId: `exit-plan-${randomUUID()}`,
				toolName: "exit_plan_mode",
				args: {
					plan,
					planFile
				},
				riskLevel: "medium",
				reason: "Exit plan mode?"
			}]);
			yield signal;
			const choice = await promise;
			let body;
			if (choice?.behavior === "deny") body = `Plan rejected${choice.feedback ? ` — feedback: ${choice.feedback}` : ""}. Stay in plan mode, revise the plan file, and call exit_plan_mode again.`;
			else {
				setMode("default");
				body = plan.trim() === "" ? "User has approved exiting plan mode. You can now proceed." : `User has approved your plan. You can now start coding.

Your plan has been saved to: ${planFile}

## Approved Plan:
${plan}`;
			}
			out.push(new ToolMessage({
				content: body,
				name: call.name,
				tool_call_id: toolCallId
			}));
			continue;
		}
		try {
			const rejected = rejectedMap.get(toolCallId);
			if (rejected !== void 0) {
				out.push(new ToolMessage({
					content: `[Rejected]${rejected ? ` ${rejected}` : ""}`,
					name: call.name,
					tool_call_id: toolCallId
				}));
				continue;
			}
			const v = evaluateToolApproval(call.name, call.args ?? {});
			if (v.verdict === "deny") {
				out.push(new ToolMessage({
					content: `[Blocked: ${v.reason}]`,
					name: call.name,
					tool_call_id: toolCallId
				}));
				continue;
			}
			const meta = toolMeta[call.name];
			const alreadyHandled = !!(state.metadata?.autoApproved)?.includes(toolCallId);
			if (v.verdict === "prompt" && meta?.interactive === "tool_approval" && getModeSnapshot() === "default" && !alreadyHandled) {
				const diff = await computeApprovalDiff(call.name, call.args ?? {});
				const { promise, signal } = park([{
					toolCallId,
					toolName: call.name,
					args: call.args ?? {},
					riskLevel: meta?.riskLevel ?? "medium",
					reason: v.reason,
					canAlwaysAllow: meta?.alwaysAllow !== false,
					...diff ? { diff } : {}
				}]);
				yield signal;
				if ((await promise)?.behavior === "deny") {
					out.push(new ToolMessage({
						content: `[Rejected]`,
						name: call.name,
						tool_call_id: toolCallId
					}));
					continue;
				}
			}
		} catch (e) {}
		try {
			let output;
			if (tool) {
				output = await tool.invoke(call.args ?? {}, toolConfig);
				for (const c of subChunks.splice(0)) yield c;
				if (output == null) output = "";
				else if (typeof output !== "string" && !Array.isArray(output)) output = JSON.stringify(output);
			} else output = `Tool "${call.name}" not available.`;
			out.push(new ToolMessage({
				content: output,
				name: call.name,
				tool_call_id: toolCallId
			}));
		} catch (e) {
			out.push(new ToolMessage({
				content: `Error: ${e.message}`,
				name: call.name,
				tool_call_id: toolCallId
			}));
		}
	}
	return out;
}
//#endregion
export { executeTools };
