/** Tools execution (the rewritten tools node). `ask` and `exit_plan_mode`
 *  are special-cased because their bodies used to call LangGraph
 *  `interrupt()` — that can't be replayed outside the graph, so the loop
 *  owns their interrupt + result formatting directly. Every other tool
 *  runs via `.invoke()`; a `prompt`-verdict interactive call in default
 *  mode parks for an in-tool approval (CC `canUseTool` parity). */
import { ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import { mkdir, writeFile } from "fs/promises";
import { randomUUID } from "crypto";
import { join } from "path";
import { tools, toolMeta, InteractiveType } from "../core/tool-registry.js";
import { evaluateToolApproval } from "../../utils/permissions/index.js";
import { computeApprovalDiff } from "../graph/approval.js";
import { getLuckyDir } from "@/config/index.js";
import { setMode } from "../core/mode-store.js";
import { DEFAULT_SESSION, type AgentStateType } from "../core/state.js";
import { park } from "./suspended.js";
import type { StreamChunk } from "../coordinator/types.js";
import type { ParkSignal, TurnOptions } from "./types.js";

export async function* executeTools(state: AgentStateType, opts: TurnOptions): AsyncGenerator<StreamChunk | ParkSignal, ToolMessage[]> {
  const extraTools = opts.extraTools ?? [];
  const toolMap = new Map<string, StructuredTool>();
  for (const t of tools) toolMap.set(t.name, t);
  for (const t of extraTools) toolMap.set(t.name, t);
  const msgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
  const last = msgs[msgs.length - 1] as any;
  const calls: Array<{ name: string; id?: string; args?: any }> = last?.tool_calls ?? [];
  if (calls.length === 0) return [];
  const sid = state.sessionId || opts.sessionId || DEFAULT_SESSION;

  let hookCaps: { pre: boolean; post: boolean } | undefined;
  try {
    const { hasHooks } = await import("@/services/plugins/hooks.js");
    const pre = hasHooks("PreToolUse"), post = hasHooks("PostToolUse");
    if (pre || post) hookCaps = { pre, post };
  } catch {}

  // `agentName` must ride in configurable so the subagent tool reads the real
  // parent identity (parentName) — without it nested/forked spawns default to
  // "main", deadening the fork recursion guard and pointing cycle detection at
  // the wrong parent chain.
  const toolConfig = { configurable: { sessionId: sid, thread_id: sid, cwd: opts.cwd, agentName: opts.agentName, onChunk: opts.onChunk }, signal: opts.signal };
  const out: ToolMessage[] = [];
  for (const call of calls) {
    const tool = toolMap.get(call.name);
    const toolCallId = call.id || (call.id = `tc_${randomUUID()}`);

    // ask: park for the question set, format the answer map ourselves.
    if (call.name === "ask") {
      const qs = Array.isArray(call.args?.questions) ? call.args.questions : [];
      const { promise, signal } = park([{
        toolCallId: "ask", toolName: "ask", args: { questions: qs }, riskLevel: "low",
        reason: qs[0]?.question ?? "",
      }]);
      yield signal;
      const reply = (await promise) as { answers?: Record<string, string> } | undefined;
      const answers = reply?.answers ?? {};
      const body = qs.map((q: any) => {
        const a = answers[q.question];
        return a != null && a !== "" ? `"${q.question}"\n  "${a}"` : `"${q.question}"\n  (no answer)`;
      }).join("\n");
      out.push(new ToolMessage({ content: body, name: call.name, tool_call_id: toolCallId }));
      continue;
    }

    // exit_plan_mode: persist the plan, park for approval, switch mode on allow.
    if (call.name === "exit_plan_mode") {
      const plan = typeof call.args?.plan === "string" ? call.args.plan : "";
      const dir = join(getLuckyDir(), "sessions", sid);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const planFile = join(dir, `plan-${stamp}.md`);
      try { await mkdir(dir, { recursive: true }); await writeFile(planFile, plan, "utf-8"); } catch {}
      const { promise, signal } = park([{
        toolCallId: `exit-plan-${randomUUID()}`, toolName: "exit_plan_mode",
        args: { plan, planFile }, riskLevel: "medium",
        reason: `Plan written to ${planFile}. Approve to switch to execution mode and start implementing.`,
      }]);
      yield signal;
      const choice = (await promise) as { behavior?: "allow" | "deny"; feedback?: string } | undefined;
      let body: string;
      if (choice?.behavior === "deny") {
        body = `Plan saved at ${planFile} but NOT approved${choice.feedback ? ` — feedback: ${choice.feedback}` : ""}. Stay in plan mode to revise.`;
      } else {
        setMode("default");
        body = `Plan approved and persisted at ${planFile}. Switched to execution mode — proceed with implementation.`;
      }
      out.push(new ToolMessage({ content: body, name: call.name, tool_call_id: toolCallId }));
      continue;
    }

    if (tool && hookCaps?.pre) {
      try {
        const { runHooks } = await import("@/services/plugins/hooks.js");
        const hr = await runHooks({ sessionId: sid, event: "PreToolUse", toolName: call.name, toolInput: call.args });
        if (hr.block) { out.push(new ToolMessage({ content: `[Blocked by hook: ${hr.block}]`, name: call.name, tool_call_id: toolCallId })); continue; }
      } catch {}
    }

    // Permission re-check at execution authority.
    try {
      const v = evaluateToolApproval(call.name, call.args ?? {});
      if (v.verdict === "deny") { out.push(new ToolMessage({ content: `[Blocked: ${v.reason}]`, name: call.name, tool_call_id: toolCallId })); continue; }
      const meta = toolMeta[call.name];
      const autoApproved = (state.metadata as any)?.autoApproved as string[] | undefined;
      const alreadyHandled = !!autoApproved?.includes(toolCallId);
      if (v.verdict === "prompt" && meta?.interactive === InteractiveType.ToolApproval && getModeSnapshot() === "default" && !alreadyHandled) {
        const diff = await computeApprovalDiff(call.name, call.args ?? {});
        const { promise, signal } = park([{
          toolCallId, toolName: call.name, args: call.args ?? {},
          riskLevel: meta?.riskLevel ?? "medium", reason: v.reason,
          canAlwaysAllow: meta?.alwaysAllow !== false,
          ...(diff ? { diff } : {}),
        }]);
        yield signal;
        const resumed = (await promise) as { behavior?: "allow" | "deny" } | undefined;
        if (resumed?.behavior === "deny") { out.push(new ToolMessage({ content: `[Rejected]`, name: call.name, tool_call_id: toolCallId })); continue; }
      }
    } catch (e: any) {
      // No LangGraph interrupt sentinel to propagate here — park signals are
      // explicit yields, not throws. A stray throw is a real tool error.
    }

    try {
      let output: any;
      if (tool) {
        output = await tool.invoke(call.args ?? {}, toolConfig);
        if (output == null) output = "";
        else if (typeof output !== "string" && !Array.isArray(output)) output = JSON.stringify(output);
        if (hookCaps?.post) {
          try {
            const { runHooks } = await import("@/services/plugins/hooks.js");
            const hr = await runHooks({ sessionId: sid, event: "PostToolUse", toolName: call.name, toolInput: call.args, toolResponse: output });
            if (hr.modify) output = hr.modify;
          } catch {}
        }
      } else {
        output = `Tool "${call.name}" not available.`;
      }
      out.push(new ToolMessage({ content: output, name: call.name, tool_call_id: toolCallId }));
    } catch (e: any) {
      out.push(new ToolMessage({ content: `Error: ${e.message}`, name: call.name, tool_call_id: toolCallId }));
    }
  }
  return out;
}

import { getModeSnapshot } from "../core/mode-store.js";