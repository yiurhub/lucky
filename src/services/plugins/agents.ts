/** Plugin-contributed static agent templates (Claude-Code `agents/*.md`).
 *
 *  Each `agents/<name>.md` carries YAML frontmatter (name, description, tools,
 *  model) and a body that is the agent's system prompt. The loader parses
 *  every file in a plugin's `agents/` dir (or the manifest `agents` path) and
 *  registers the templates here. The subagent tool dispatches to a template
 *  by name — spawning a nested invoke seeded with the template's system
 *  prompt — so a plugin can ship specialist agents the LLM delegates to via
 *  `subagent(name="<agent>", prompt=…)`. Unregister on plugin uninstall. */

import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("plugin-agents");

export interface PluginAgent {
  /** Dispatch name (the .md filename, or frontmatter `name`). */
  name: string;
  description: string;
  /** Body (after frontmatter) — the agent's system prompt. */
  systemPrompt: string;
  /** Optional allow-list of tool names the agent may use. */
  tools?: string[];
  /** Optional model id override (format "provider/modelId"). */
  model?: string;
  /** Owning plugin — for unregister and the catalog view. */
  plugin: string;
}

const agents = new Map<string, PluginAgent>();

/** Parse a Claude-Code agent .md into a template. Frontmatter carries
 *  name/description/tools/model; the body is the system prompt. A missing
 *  `name` falls back to the filename. An empty body is still registered
 *  (the agent may rely on tools alone). */
function parseAgentMd(file: string, fallbackName: string, plugin: string): PluginAgent | null {
  const raw = readFileSync(file, "utf-8");
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  let name = fallbackName;
  let description = "";
  let tools: string[] | undefined;
  let model: string | undefined;
  let body = raw;
  if (m) {
    const fm = m[1];
    body = m[2];
    const get = (key: string): string | undefined => {
      const mm = fm.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
      return mm?.[1]?.trim().replace(/^["']|["']$/g, "");
    };
    const fmName = get("name");
    if (fmName) name = fmName;
    description = get("description") ?? "";
    const toolsRaw = get("tools");
    if (toolsRaw) tools = toolsRaw.replace(/[\[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean);
    const modelRaw = get("model");
    if (modelRaw) model = modelRaw;
  }
  const systemPrompt = body.trim();
  if (!systemPrompt && !description) {
    log.warn({ plugin, file: fallbackName }, "agent .md has no body and no description — skipped");
    return null;
  }
  return { name, description: description || `Plugin agent: ${name}`, systemPrompt, ...(tools?.length ? { tools } : {}), ...(model ? { model } : {}), plugin };
}

/** Register every `agents/*.md` (or manifest-declared path) under `plugin`.
 *  Re-registering replaces that plugin's set. Name collisions keep the first
 *  plugin's agent (logged) — same posture as plugin commands. */
export function registerPluginAgents(plugin: string, agentsDir: string): void {
  unregisterPluginAgents(plugin);
  if (!existsSync(agentsDir)) return;
  let count = 0;
  for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const tmpl = parseAgentMd(join(agentsDir, entry.name), entry.name.replace(/\.md$/i, ""), plugin);
    if (!tmpl) continue;
    if (agents.has(tmpl.name)) {
      log.warn({ plugin, name: tmpl.name, owner: agents.get(tmpl.name)!.plugin }, "agent name already registered — kept first");
      continue;
    }
    agents.set(tmpl.name, tmpl);
    count++;
  }
  if (count) log.info({ plugin, count }, "registered plugin agents");
}

export function unregisterPluginAgents(plugin: string): void {
  for (const [name, a] of agents) if (a.plugin === plugin) agents.delete(name);
}

export function getPluginAgent(name: string): PluginAgent | undefined {
  return agents.get(name);
}

export function getPluginAgents(): PluginAgent[] {
  return [...agents.values()];
}
