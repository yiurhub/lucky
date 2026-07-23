import { tool as lcTool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { extractToolMeta } from "./runtime/tool-meta.js";
import { DEFAULT_SESSION } from "./state.js";
import logger from "@/utils/logger.js";
import { bashTool, bashOutputTool } from "./tools/bash/bash.tool.js";
import { readTool } from "./tools/read/read.tool.js";
import { writeTool } from "./tools/write/write.tool.js";
import { editTool } from "./tools/edit/edit.tool.js";
import { globTool } from "./tools/search/glob.tool.js";
import { grepTool } from "./tools/search/grep.tool.js";
import { memoryTool } from "./tools/memory/memory.tool.js";
import { cronListTool, cronAddTool, cronRemoveTool } from "./tools/scheduler/cron.tool.js";
import { taskListTool, taskAddTool, taskRemoveTool } from "./tools/scheduler/task.tool.js";
import { skillTool } from "./tools/skill/skill.tool.js";
import { enterPlanModeTool, exitPlanModeTool } from "./tools/plan/plan.tool.js";
import { askTool } from "./tools/ask/ask.tool.js";
import { webSearchTool } from "./tools/search/web-search.tool.js";
import { editPersonaTool } from "./tools/persona/edit-persona.tool.js";
import { sessionSearchTool } from "./tools/search/session-search.tool.js";
import { subagentTool } from "./tools/agent/agent.tool.js";
import { sendMessageTool } from "./tools/agent/send-message.tool.js";

const log = logger("tools");


// Re-export the tool contract so existing consumers (loop.ts / nodes.ts /
// ToolCallCard.tsx / chat-model-adapter.ts) keep importing from "tools.js"
// unchanged. New code should import directly from "./tool.js".
export { InteractiveType, ToolMeta, toolMeta, toolDisplayLabel } from "./tool.js";

// Registry barrel — tools live in ./tools/<name>/*.tool.ts.
// runAgentBackground + bgAgents → ./tools/agent/agent.tool.ts
// worktree + fork helpers → ./tools/agent/agent.tool.ts
// runShell + bash/bash_output tools -> ./tools/bash/{shell,bash.tool}.ts
// read tool -> ./tools/read/read.tool.ts
// write tool -> ./tools/write/write.tool.ts
// edit tool (update deprecated, removed) -> ./tools/edit/edit.tool.ts
// glob tool -> ./tools/search/glob.tool.ts
// grep tool (+ pathExists) -> ./tools/search/grep.tool.ts
// memory tool -> ./tools/memory/memory.tool.ts
// cron tools -> ./tools/scheduler/cron.tool.ts
// skill tool -> ./tools/skill/skill.tool.ts
// task tools -> ./tools/scheduler/task.tool.ts
// subagent → ./tools/agent/agent.tool.ts
// plan → ./tools/plan/plan.tool.ts
// ask → ./tools/ask/ask.tool.ts
// web_search → ./tools/search/web-search.tool.ts
// edit_persona → ./tools/persona/edit-persona.tool.ts
// session_search → ./tools/search/session-search.tool.ts
// send_message → ./tools/agent/send-message.tool.ts
export const tools: StructuredTool[] = [bashTool, bashOutputTool, readTool, writeTool, editTool, globTool, grepTool, memoryTool, sessionSearchTool, cronListTool, cronAddTool, cronRemoveTool, taskListTool, taskAddTool, taskRemoveTool, subagentTool, sendMessageTool, skillTool, askTool, webSearchTool, editPersonaTool, enterPlanModeTool, exitPlanModeTool];

/** Wrap a frontend-supplied tool schema (no backend impl) as a passthrough
 *  StructuredTool. The schema is exposed to the LLM via bindTools so it can
 *  emit valid tool_calls; the body returns a stub so the custom tools node
 *  can "execute" the call without crashing on unknown tools and the LLM
 *  gets a sensible tool result to continue. The real effect runs
 *  client-side — the frontend's SSE handler reacts to tool_start and does
 *  the actual work. */
export function wrapAsPassthrough(def: {
  type?: string;
  function?: { name: string; description?: string; parameters?: any };
  name?: string;
  description?: string;
  input_schema?: any;
}): StructuredTool {
  const { name, description, schema } = extractToolMeta(def);
  return lcTool(
    async () => `${name} (executed client-side via SSE)`,
    { name, description, schema },
  );
}

/** Append the Provider's LangChain tools to the shared `tools` array.
 *  Built-in core tools (memory, bash, read, etc.) live directly in
 *  this file — Provider tools come through here as ready-to-bind
 *  StructuredTool instances. Idempotent — re-calling with the same
 *  Provider is a no-op.
 *
 *  Hermes-aligned model: providers expose tool schemas via
 *  `provider.getToolSchemas()` and dispatch calls through
 *  `provider.handleToolCall(name, args, kwargs)`. Each schema becomes a
 *  LangChain tool whose body forwards into the provider's dispatcher —
 *  the LLM only ever sees one StructuredTool per provider tool, but the
 *  execution path is uniform with hermes. */
export function registerProviderTools(provider: import("@/services/providers/memory/provider.js").MemoryProvider): void {
  const existing = new Set(tools.map((t) => t.name));
  for (const schema of provider.getToolSchemas()) {
    if (existing.has(schema.name)) continue;
    const wrapped = lcTool(
      async (args: Record<string, unknown>, config?: { configurable?: { sessionId?: string } }) => {
        const sid = config?.configurable?.sessionId ?? DEFAULT_SESSION;
        const result = await provider.handleToolCall!(schema.name, args, { sessionId: sid });
        return typeof result === "string" ? result : JSON.stringify(result);
      },
      {
        name: schema.name,
        description: schema.description,
        schema: schemaToZod(schema.parameters),
      },
    );
    (wrapped as any)._source = "provider";
    tools.push(wrapped);
    existing.add(schema.name);
  }
}

/** Translate an OpenAI-style JSON schema (provider's `parameters`) into
 *  the Zod shape LangChain's tool factory needs. Mirrors the OpenAI
 *  function-calling shape we receive from `provider.getToolSchemas()`;
 *  primitive types covered, deep object/array validation skipped
 *  (LangChain's tool() serialises whatever zod returns back into a JSON
 *  schema that the LLM reads anyway — runtime coercion isn't lost, only
 *  the intellisense). */
function schemaToZod(params: { type: "object"; properties: Record<string, any>; required?: string[] }) {
  const shape: Record<string, any> = {};
  for (const [key, raw] of Object.entries(params.properties ?? {})) {
    const t = raw?.type;
    if (t === "string") shape[key] = z.string().optional();
    else if (t === "integer" || t === "number") shape[key] = z.number().optional();
    else if (t === "boolean") shape[key] = z.boolean().optional();
    else if (t === "array") shape[key] = z.array(z.any()).optional();
    else shape[key] = z.any();
  }
  return z.object(shape);
}

/** Append plugin-contributed tools. Tagged with `_source="plugin"` so
 *  `syncExternalTools`'s reconcile loop (which only splices `_source="mcp"`)
 *  leaves them alone — MCP server up/down events must NOT delete plugin
 *  tools. Builtins still win on name collisions. */
export function registerPluginTools(pluginTools: StructuredTool[]): void {
  const existing = new Set(tools.map((t) => t.name));
  let added = 0;
  for (const t of pluginTools) {
    if (existing.has(t.name)) continue;
    (t as any)._source = "plugin";
    tools.push(t);
    existing.add(t.name);
    added++;
  }
  if (added < pluginTools.length) {
    log.warn({ skipped: pluginTools.length - added }, "plugin tools skipped (name collision with builtin)");
  }
}

/** Reconcile the `tools` array's MCP subset against `mcpTools` — the live set
 *  of currently-connected MCP tools. MCP tools that dropped off (server
 *  removed) are spliced out; new ones are appended. Builtins are never
 *  touched. Called after every MCP add/remove so the change is live on the
 *  NEXT agent turn without recompiling the graph: callModel re-binds tools
 *  every turn from this array (nodes.ts llmInvoke). Idempotent. */
export function syncExternalTools(mcpTools: StructuredTool[]): void {
  for (const t of mcpTools) (t as any)._source = "mcp";
  const incoming = new Map(mcpTools.map((t) => [t.name, t]));
  // Drop MCP tools no longer connected (iterate backwards for a safe splice).
  for (let i = tools.length - 1; i >= 0; i--) {
    if ((tools[i] as any)._source === "mcp" && !incoming.has(tools[i].name)) {
      tools.splice(i, 1);
    }
  }
  // Append newly-connected tools not already present (builtins win on name).
  const existing = new Set(tools.map((t) => t.name));
  for (const t of mcpTools) {
    if (!existing.has(t.name)) {
      tools.push(t);
      existing.add(t.name);
    }
  }
}



