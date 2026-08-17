import { tool as lcTool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import fg from "fast-glob";
import { fileURLToPath, pathToFileURL } from "url";
import { dirname, join } from "path";
import { extractToolMeta } from "../runtime/tool-meta.js";
import { DEFAULT_SESSION } from "./state.js";
import logger from "@/utils/logger.js";

const log = logger("tools");

const SELF_DIR = dirname(fileURLToPath(import.meta.url));

export { InteractiveType, ToolMeta, toolMeta, toolDisplayLabel } from "./tool.js";

export const tools: StructuredTool[] = [];

let builtinToolsLoaded = false;

export async function initBuiltinTools(): Promise<void> {
  if (builtinToolsLoaded) return;
  builtinToolsLoaded = true;
  const pattern = join(SELF_DIR, "..", "tools", "**", "*.tool.ts").replace(/\\/g, "/");
  const files = await fg(pattern, { absolute: true });
  const seen = new Set<string>();
  for (const file of files.sort()) {
    try {
      const mod = await import(pathToFileURL(file).href);
      for (const value of Object.values(mod)) {
        if (
          value &&
          typeof value === "object" &&
          "name" in value &&
          "schema" in value &&
          typeof (value as any).invoke === "function" &&
          !seen.has((value as any).name)
        ) {
          tools.push(value as StructuredTool);
          seen.add((value as any).name);
        }
      }
    } catch (e: any) {
      log.warn({ file, err: e?.message }, "failed to load tool file");
    }
  }
  log.info({ count: tools.length, files: files.length }, "builtin tools loaded");
}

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

export function registerProviderTools(provider: { getToolSchemas(): Array<{ name: string; description: string; parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] } }>; handleToolCall?: (name: string, args: Record<string, unknown>, ctx: { sessionId: string }) => Promise<unknown> }): void {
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

export function syncExternalTools(mcpTools: StructuredTool[]): void {
  for (const t of mcpTools) (t as any)._source = "mcp";
  const incoming = new Map(mcpTools.map((t) => [t.name, t]));
  for (let i = tools.length - 1; i >= 0; i--) {
    if ((tools[i] as any)._source === "mcp" && !incoming.has(tools[i].name)) {
      tools.splice(i, 1);
    }
  }
  const existing = new Set(tools.map((t) => t.name));
  for (const t of mcpTools) {
    if (!existing.has(t.name)) {
      tools.push(t);
      existing.add(t.name);
    }
  }
}
