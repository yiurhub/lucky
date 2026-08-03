/** ACP turn driver — the `invoke()` branch for `type:'acp'` agents. Runs the
 *  session's `runTurn` generator with the same streaming/non-streaming +
 *  inflight-gate semantics as the native QueryEngine path, so the shared
 *  `/chat` route and the frontend `streamAgentMessage` need zero changes. */

import { inflight } from "@/agents/coordinator/inflight.js";
import type { InvokeOptions, StreamChunk } from "@/agents/coordinator/types.js";
import * as registry from "@/agents/core/registry.js";
import { getAcpSession } from "./index.js";

/** True when the given session is owned by an acp agent (used by invoke to
 *  branch before ensureEngine). Lazily reattaches persisted agent defs — a
 *  fresh backend restart may not have hit GET /agents before the first /chat. */
export async function isAcpTurn(sessionId: string): Promise<boolean> {
  let a = registry.findAgentBySession(sessionId);
  if (!a) {
    try {
      const { listAgentDefs } = await import("@/services/bootstrap/agent-store.js");
      for (const def of await listAgentDefs()) {
        if (!registry.getAgent(def.name)) {
          registry.registerAgent({
            name: def.name,
            sessionId: def.sessionId,
            parentName: def.parentName,
            persona: def.persona,
            model: def.model,
            description: def.description,
            type: def.type,
            cli: def.cli,
            group: def.group,
            enabled: def.enabled,
            status: "idle",
          });
        }
      }
    } catch { /* best-effort */ }
    a = registry.findAgentBySession(sessionId);
  }
  return a?.type === "acp";
}

export async function runAcpTurn(
  message: string,
  options: InvokeOptions,
): Promise<string | AsyncGenerator<StreamChunk>> {
  const agent = registry.findAgentBySession(options.sessionId);
  if (!agent || agent.type !== "acp" || !agent.cli) {
    throw new Error(`session ${options.sessionId} is not an acp agent`);
  }
  const acp = getAcpSession(agent.sessionId, agent.cli);
  const resume = options.resume as { behavior?: "allow" | "deny"; option?: string; feedback?: string } | undefined;
  const reentrant = options.reentrant ?? false;
  const acquired = reentrant ? null : await inflight.acquireRun(options.sessionId, { callerSignal: options.signal, gentle: options.gentle });
  const signal = acquired?.signal ?? options.signal ?? new AbortController().signal;

  if (options.streaming) {
    const gen = acp.runTurn(resume || options.continue ? "" : message, { resume, signal });
    if (reentrant) return gen;
    return (async function* () {
      try { yield* gen; }
      finally { acquired?.finish(); }
    })();
  }

  // Non-streaming: drain tokens to a string, mirroring engine.sync.
  let out = "";
  try {
    for await (const chunk of acp.runTurn(resume || options.continue ? "" : message, { resume, signal })) {
      if (typeof chunk === "string") out += chunk;
      else if (chunk.type === "token") out += chunk.content;
      else if (chunk.type === "error") {
        out += `\n[Error: ${chunk.errors.map((e) => e.message).join("; ")}]`;
        if (options.onChunk) options.onChunk(chunk);
      }
    }
  } finally {
    acquired?.finish();
  }
  return out.trim() || "Done";
}
