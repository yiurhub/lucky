/** Shared plugin types + manifest discovery (Claude-Code-aligned).

 *  A plugin's capabilities are DETECTED, not declared: skill/commands/mcp/
 *  agents/hooks from the dir layout + manifest, tools/memory-provider from
 *  importing the entry and duck-typing. There is no `provides` flag — the
 *  loader and the list view both call probeStaticCaps / loadPlugin, so they
 *  always agree.
 *
 *  Manifest discovery order is Claude-Code's: `.claude-plugin/plugin.json`
 *  FIRST, then legacy root `plugin.json`, then the Hermes `plugin.yaml`
 *  fallback (a subset of fields). Unknown top-level keys are STRIPPED, not
 *  rejected (zod default) — same posture as CC, so a foreign manifest with
 *  extra fields loads instead of throwing; nested config objects stay
 *  explicit so a typo in `userConfig` is caught. */

import { existsSync, readFileSync } from "fs";
import { join, resolve, sep } from "path";
import { z } from "zod";
import { parse as parseYaml } from "yaml";
import { McpServerSchema } from "@/config/schemas.js";
import { loadConfig, writeConfig } from "@/config/index.js";
import type { StructuredTool } from "@langchain/core/tools";
import type { LuckyLogger } from "@/utils/logger.js";

/** Relative path, or a list of them — the shape every CC component-field
 *  declaration accepts (commands/agents/skills). The loader also auto-detects
 *  the conventional dirs, so a manifest path is only needed for non-standard
 *  locations. */
const PathOrList = z.union([z.string(), z.array(z.string())]);

/** CC `plugin.json` manifest. Unknown top-level keys are stripped (no
 *  `.passthrough()`); `entry` is lucky's code-cap extension (CC ignores it).
 *  Component fields accept a path / path-list so a CC plugin pointing at a
 *  non-conventional dir still validates. */
export const PluginManifestSchema = z.object({
  // ── metadata (CC PluginManifestMetadataSchema subset) ──
  name: z.string().min(1),
  version: z.string().optional(),
  description: z.string().optional(),
  author: z.union([
    z.string(),
    z.object({ name: z.string(), email: z.string().optional(), url: z.string().optional() }),
  ]).optional(),
  homepage: z.string().optional(),
  repository: z.union([
    z.string(),
    z.object({ url: z.string(), type: z.string().optional() }),
  ]).optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  dependencies: z.array(z.union([
    z.string(),
    z.object({ name: z.string().optional(), repository: z.string().optional(), version: z.string().optional() }),
  ])).optional(),
  /** Hermes-style `pip_dependencies` — NOT supported. lucky never invokes a
   *  package manager; plugins must self-bundle their deps or use the
   *  marketplace's MCP server layer. The field is parsed (Hermes parity)
   *  but every entry is surfaced as a load-time warning so authors see
   *  why their plugin won't auto-install. */
  pip_dependencies: z.array(z.string()).optional(),
  /** Hermes-style manifest version; carried for forward-compat, not hard-gated. */
  manifest_version: z.number().optional(),
  // ── lucky code-cap entry (lucky extension; CC ignores) ──
  entry: z.string().optional(),
  // ── component path declarations (CC) — loader also auto-detects dirs ──
  commands: PathOrList.optional(),
  agents: PathOrList.optional(),
  skills: PathOrList.optional(),
  /** hooks may be a path to a hooks.json, a list, or an inline record. */
  hooks: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]).optional(),
  // ── MCP servers (CC + lucky align on McpServerSchema) ──
  mcpServers: z.record(z.string(), McpServerSchema).optional(),
  // ── typed user-config options (CC userConfig) ──
  userConfig: z.record(z.string(), z.object({
    type: z.enum(["string", "number", "boolean", "directory", "file"]).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
    required: z.boolean().optional(),
    /** Sensitive values route to secure storage, not config.json. */
    sensitive: z.boolean().optional(),
  })).optional(),
});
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
  /** False when the user disabled the plugin (enabledPlugins[name] === false);
   *  absent/true ⇒ enabled. Surfaced by `list` so the TUI shows state. */
  enabled?: boolean;
  /** Plugin version at install time, for the update comparator. */
  installedVersion?: string;
  /** True for plugins shipped under src/plugins/ — always-on, not installed
   *  from a source, and never uninstallable/disablable. Surfaced so the TUI
   *  and the lifecycle verbs can guard them. */
  builtin?: boolean;
}

export interface InstallResult {
  ok: boolean;
  plugin?: PluginListEntry;
  error?: string;
}

/** A plugin-contributed slash command. The TUI dispatches `/<name>` by sending
 *  body as the next user message (Claude Code `/` semantics). On a bare-name
 *  collision the registry stores it under `<plugin>:<name>` and the user types
 *  `/<plugin>:<name>`. */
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
  /** Per-plugin data dir (~/.lucky/plugins-data/<name>/) that survives
   *  `plugin update` and is removed on uninstall unless --keep-data. The
   *  CC equivalent is ${CLAUDE_PLUGIN_DATA}. */
  dataDir: string;
  /** Resolved userConfig: declared defaults overlaid with values the user
   *  stored in `config.plugins.pluginConfigs[name]`. Empty when the plugin
   *  declares no options. */
  userConfig?: Record<string, unknown>;
}

/** The contract a code plugin's entry default-export conforms to. Declarative
 *  plugins (skill/commands/mcp/agents/hooks) ship no entry. Authors get type
 *  safety via `export default { … } satisfies Plugin`; the loader duck-types
 *  every field, so untyped or foreign entries load too. A memory-backend
 *  plugin conforms to the MemoryProvider shape instead and is detected
 *  separately. */
export interface Plugin {
  /** lucky injects core services before any capability call. */
  injectCore?(core: PluginCore): void;
  /** Contribute LangChain tools, registered on the agent's tool set. */
  getTools?(): Promise<StructuredTool[]>;
}

// ── identifier model (CC `name@marketplace`) ──

/** CC plugin-id regex: both halves lead with alphanumeric, then alnum/hyphen/
 *  dot/underscore. Case-insensitive. Marketplace half is optional at parse
 *  time (bare `name` is allowed), but a full id must match this. */
export const PLUGIN_ID_REGEX = /^[a-z0-9][-a-z0-9._]*@[a-z0-9][-a-z0-9._]*$/i;

/** Names only github.com/anthropics sources may carry — guards against a
 *  third-party marketplace impersonating an official one. Mirrors CC's
 *  ALLOWED_OFFICIAL_MARKETPLACE_NAMES. */
const RESERVED_MARKETPLACE_NAMES = new Set([
  "claude-code-marketplace", "claude-code-plugins", "claude-plugins-official",
  "anthropic-marketplace", "anthropic-plugins", "agent-skills",
  "life-sciences", "knowledge-work-plugins",
]);
const OFFICIAL_HOST = "github.com/anthropics/";

export function isReservedMarketplaceName(name: string): boolean {
  return RESERVED_MARKETPLACE_NAMES.has(name.toLowerCase());
}

/** A source string is eligible to claim a reserved name only when it points
 *  at the official org (github:anthropics/…, github.com/anthropics/…, or a
 *  bare anthropics/repo shorthand). */
export function isOfficialSource(source: string): boolean {
  const s = source.toLowerCase();
  return s.includes(OFFICIAL_HOST) || s.startsWith("github:anthropics/") || /^anthropics\//.test(s);
}

/** Split `name@marketplace` on the FIRST `@`. A bare `name` (no `@`) yields
 *  `{ name, marketplace: undefined }`. Multiple `@` → marketplace half keeps
 *  everything after the first (git SSH URLs `git@host:path` carry an `@` but
 *  are not ids — callers gate on PLUGIN_ID_REGEX first). */
export function parsePluginIdentifier(id: string): { name: string; marketplace?: string } {
  const at = id.indexOf("@");
  if (at < 0) return { name: id };
  return { name: id.slice(0, at), marketplace: id.slice(at + 1) };
}

/** Resolve `rel` under `basePath` and refuse anything that escapes the base
 *  (path traversal). Mirrors CC's validatePathWithinBase — used for local
 *  plugin sources and marketplace subdir extraction. */
export function validatePathWithinBase(basePath: string, rel: string): string {
  const base = resolve(basePath);
  const full = resolve(base, rel);
  if (full !== base && !full.startsWith(base + sep)) {
    throw new Error(`path escapes plugin base: ${rel}`);
  }
  return full;
}

/** Read a plugin manifest from `dir`, trying the Claude-Code path first, then
 *  the legacy root path, then the Hermes path. null when none are present (a
 *  pure-SKILL.md plugin) or any present file fails to parse — callers treat
 *  both as "no manifest" and fall back to dir-name + declarative detection.
 *  The Hermes path extracts a subset (name/version/description) — Hermes's
 *  `provides` field is informational only, lucky detects capabilities from
 *  the dir layout. */
export function readPluginManifest(dir: string): PluginManifest | null {
  for (const rel of [join(".claude-plugin", "plugin.json"), "plugin.json"]) {
    const file = join(dir, rel);
    if (!existsSync(file)) continue;
    try {
      return PluginManifestSchema.parse(JSON.parse(readFileSync(file, "utf-8")));
    } catch {
      return null;
    }
  }
  // Hermes fallback — `plugin.yaml` at the plugin root. We only carry the
  // fields lucky cares about; Hermes's `provides`/`hooks` are detected by
  // dir layout + the loader, not by manifest fields.
  const hermesFile = join(dir, "plugin.yaml");
  if (existsSync(hermesFile)) {
    try {
      // ESM-static import — `require("yaml")` is a CJS-ism that is undefined
      // under the tsx ESM runtime, which silently dropped every hermes-format
      // manifest (plugin.yaml) to null and left builtin providers unregistered.
      const parsed = parseYaml(readFileSync(hermesFile, "utf-8")) as Record<string, unknown> | null;
      if (parsed && typeof parsed.name === "string") {
        return PluginManifestSchema.parse({
          name: parsed.name,
          version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
          description: typeof parsed.description === "string" ? parsed.description : undefined,
          ...(typeof parsed.entry === "string" ? { entry: parsed.entry } : {}),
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
  if (existsSync(join(dir, "skills")) || existsSync(join(dir, "SKILL.md")) || manifest?.skills) caps.push("skill");
  if (existsSync(join(dir, "commands")) || manifest?.commands) caps.push("commands");
  if (existsSync(join(dir, "agents")) || manifest?.agents) caps.push("agents");
  if (existsSync(join(dir, "hooks")) || existsSync(join(dir, "hooks.json")) || manifest?.hooks) caps.push("hooks");
  if (manifest?.mcpServers && Object.keys(manifest.mcpServers).length > 0) caps.push("mcp");
  return caps;
}

/** Detect plugin format from the directory layout. Used by the loader to
 *  surface a clear error for unsupported shapes (Python, in particular)
 *  instead of failing deep inside an import call.
 *  Returns one of:
 *    - "claude-code": .claude-plugin/plugin.json or plugin.json present
 *    - "hermes":      plugin.yaml present
 *    - "python":      setup.py / pyproject.toml — NOT supported, must be
 *                     wrapped as an MCP server via `lucky mcp add`
 *    - "declarative": no manifest but has SKILL.md / commands/ / agents/ /
 *                     hooks/ — treated as a Claude-style bundle without entry
 *    - "unknown":     none of the above — loader will skip with a warning */
export function detectPluginFormat(dir: string): "claude-code" | "hermes" | "python" | "declarative" | "unknown" {
  if (existsSync(join(dir, ".claude-plugin", "plugin.json")) || existsSync(join(dir, "plugin.json"))) return "claude-code";
  if (existsSync(join(dir, "plugin.yaml"))) return "hermes";
  if (existsSync(join(dir, "setup.py")) || existsSync(join(dir, "pyproject.toml"))) return "python";
  if (existsSync(join(dir, "SKILL.md")) || existsSync(join(dir, "skills")) || existsSync(join(dir, "commands")) || existsSync(join(dir, "agents")) || existsSync(join(dir, "hooks"))) return "declarative";
  return "unknown";
}
