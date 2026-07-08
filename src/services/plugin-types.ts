/** Shared plugin types + manifest discovery.
 *
 *  A plugin's capabilities are DETECTED, not declared: skill/commands/mcp
 *  from the dir layout + manifest, tools/memory-provider from importing the
 *  entry and duck-typing. There is no `provides` flag — the loader and the
 *  list view both call probeStaticCaps / loadPlugin, so they always agree. */

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { z } from "zod";
import { McpServerSchema } from "@/config/schemas.js";
import { loadConfig, writeConfig } from "@/config/index.js";
import type { StructuredTool } from "@langchain/core/tools";
import type { LuckyLogger } from "@/utils/logger.js";

/** Accepts lucky's plugin.json and Claude Code's .claude-plugin/plugin.json
 *  (their mcpServers field names line up with McpServerSchema). `entry` is
 *  optional — declarative plugins have no code; code plugins point it at a
 *  module exporting getTools() and/or a MemoryProvider-shaped default. */
export const PluginManifestSchema = z.object({
  name: z.string().min(1),
  version: z.string().optional(),
  description: z.string().optional(),
  entry: z.string().optional(),
  mcpServers: z.record(z.string(), McpServerSchema).optional(),
}).passthrough();
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export interface PluginListEntry {
  name: string;
  version: string;
  /** Detected format — "claude-code" | "hermes" | "declarative" | "python" | "unknown".
   *  Helps users see at a glance which plugin shape they installed. */
  format?: "claude-code" | "hermes" | "python" | "declarative" | "unknown";
  provides: string[];
  description?: string;
  path: string;
  source: string;
  installedAt: number;
}

export interface InstallResult {
  ok: boolean;
  plugin?: PluginListEntry;
  error?: string;
}

/** A plugin-contributed slash command. The TUI dispatches `/<name>` by sending
 *  body as the next user message (Claude Code `/` semantics). */
export interface PluginCommand {
  /** Slash name (e.g. "commit") — typed as `/<name>` in the TUI. */
  name: string;
  description: string;
  /** The .md body (excluding frontmatter) sent as the user message on fire. */
  body: string;
  /** Owning plugin name — used by unregisterPluginCommands on uninstall. */
  source: string;
}

/** Services lucky injects into a code plugin's entry instance before any
 *  capability call — plugins reach core services through this rather than
 *  importing lucky internals (the loader runs outside path-alias resolution). */
export interface PluginCore {
  config: ReturnType<typeof loadConfig>;
  loadConfig: typeof loadConfig;
  writeConfig: typeof writeConfig;
  /** Pino logger tagged with the plugin's id. */
  log: (tag: string) => LuckyLogger;
  DEFAULT_SESSION: string;
  injectedAt: number;
}

/** The contract a code plugin's entry default-export conforms to. Declarative
 *  plugins (skill/commands/mcp) ship no entry. Authors get type safety via
 *  `export default { … } satisfies Plugin`; the loader duck-types every field,
 *  so untyped or foreign entries load too. A memory-backend plugin conforms to
 *  the MemoryProvider shape instead and is detected separately. */
export interface Plugin {
  /** lucky injects core services before any capability call. */
  injectCore?(core: PluginCore): void;
  /** Contribute LangChain tools, registered on the agent's tool set. */
  getTools?(): Promise<StructuredTool[]>;
}

/** Read a plugin manifest from `dir`, trying the native path first then the
 *  Claude Code path then the Hermes path. null when none are present (a
 *  pure-SKILL.md plugin) or any present file fails to parse — callers
 *  treat both as "no manifest" and fall back to dir-name + declarative
 *  detection. The Hermes path extracts a subset (name/version/description/
 *  requiresEnv) — Hermes's `provides` field is informational only, lucky
 *  detects capabilities from the dir layout. */
export function readPluginManifest(dir: string): PluginManifest | null {
  for (const rel of ["plugin.json", join(".claude-plugin", "plugin.json")]) {
    const file = join(dir, rel);
    if (!existsSync(file)) continue;
    try {
      return PluginManifestSchema.parse(JSON.parse(readFileSync(file, "utf-8")));
    } catch {
      return null;
    }
  }
  // Hermes fallback — `plugin.yaml` at the plugin root. We only carry the
  // fields lucky cares about; Hermes's `provides`/`hooks` are detected
  // by dir layout + our plugin-loader, not by manifest fields.
  const hermesFile = join(dir, "plugin.yaml");
  if (existsSync(hermesFile)) {
    try {
      const yaml = require("yaml") as typeof import("yaml");
      const parsed = yaml.parse(readFileSync(hermesFile, "utf-8")) as Record<string, unknown> | null;
      if (parsed && typeof parsed.name === "string") {
        return PluginManifestSchema.parse({
          name: parsed.name,
          version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
          description: typeof parsed.description === "string" ? parsed.description : undefined,
        });
      }
    } catch { /* fall through */ }
  }
  return null;
}

/** Detect declarative capabilities without importing any code — shared by the
 *  loader (to register) and list (to report) so the two never diverge. Code
 *  caps (tools/memory-provider) need an entry import and are detected only in
 *  the loader. */
export function probeStaticCaps(dir: string, manifest: PluginManifest | null): string[] {
  const caps: string[] = [];
  if (existsSync(join(dir, "skills")) || existsSync(join(dir, "SKILL.md"))) caps.push("skill");
  if (existsSync(join(dir, "commands"))) caps.push("commands");
  if (manifest?.mcpServers && Object.keys(manifest.mcpServers).length > 0) caps.push("mcp");
  return caps;
}

/** Detect plugin format from the directory layout. Used by the loader
 *  to surface a clear error for unsupported shapes (Python, in
 *  particular) instead of failing deep inside an import call.
 *  Returns one of:
 *    - "claude-code": plugin.json or .claude-plugin/plugin.json present
 *    - "hermes":      plugin.yaml present
 *    - "python":      setup.py / pyproject.toml — NOT supported, must be
 *                     wrapped as an MCP server via `lucky mcp add`
 *    - "declarative": no manifest but has SKILL.md / commands/ — treated
 *                     as a Claude-style skill bundle without an entry
 *    - "unknown":     none of the above — loader will skip with a warning */
export function detectPluginFormat(dir: string): "claude-code" | "hermes" | "python" | "declarative" | "unknown" {
  if (existsSync(join(dir, "plugin.json")) || existsSync(join(dir, ".claude-plugin", "plugin.json"))) return "claude-code";
  if (existsSync(join(dir, "plugin.yaml"))) return "hermes";
  if (existsSync(join(dir, "setup.py")) || existsSync(join(dir, "pyproject.toml"))) return "python";
  if (existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, "skills")) || existsSync(join(dir, "commands"))) return "declarative";
  return "unknown";
}
