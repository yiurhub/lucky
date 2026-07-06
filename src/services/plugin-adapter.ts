/** Claude Code plugin adapter.
 *
 *  Translates a Claude Code plugin (`.claude-plugin/plugin.json` +
 *  sibling subdirs) into lucky's plugin model. Mapping:
 *
 *    skills/<n>/SKILL.md   → ~/.lucky/workspaces/skills/plugin-<p>-<n>/
 *    commands/<c>.md       → materialised as a skill plugin-<p>-cmd-<c>/
 *                             AND registered in TUI COMMANDS for autocomplete.
 *                             Body is the .md prompt — Claude Code's /<c>
 *                             sends it as the user message.
 *    mcpServers            → merged into ~/.lucky/mcp.json (existing MCP client).
 *    agents/ | hooks/ | lspServers/   → no lucky analog — dropped with a warn.
 *
 *  The adapter writes a synthetic lucky `plugin.json` into the staging
 *  dir so the rest of plugin-install.ts runs unchanged. */

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { basename, join } from "path";
import { z } from "zod";
import YAML from "yaml";
import { parseSkillContent } from "@mcp-b/agent-skills";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("plugin-adapter");

const ClaudePluginSchema = z.object({
  name: z.string(),
  version: z.string().optional().default("0.0.0"),
  description: z.string().optional(),
  mcpServers: z.record(z.string(), z.any()).optional(),
}).passthrough();

export interface ClaudeCommand {
  /** Slash-command name (e.g. "commit"). */
  name: string;
  /** Description parsed from .md frontmatter, or a fallback. */
  description: string;
  /** The .md body (excluding frontmatter) — what Claude Code sends as
   *  the user message when the user types `/<name>`. */
  body: string;
  /** Plugin identifier (e.g. "my-plugin"). */
  source: string;
}

export interface AdaptedClaudePlugin {
  syntheticManifest: {
    name: string;
    version: string;
    provides: string[];
    entry: string;
    description?: string;
  };
  commands: ClaudeCommand[];
  mcpServersWritten: number;
  warnings: string[];
}

const SKILLS_DIR = () => join(getLuckyDir(), "workspaces", "skills");
const MCP_FILE = () => join(getLuckyDir(), "mcp.json");

/** True when `stagingDir` carries a Claude Code plugin manifest. */
export function isClaudePlugin(stagingDir: string): boolean {
  return existsSync(join(stagingDir, ".claude-plugin", "plugin.json"));
}

// ── Hermes adapter ────────────────────────────────────────────────
// Hermes uses `plugin.yaml` + a Python `register(ctx)` function. Node
// can't import Python — the adapter extracts metadata only and drops
// the Python entry with a warning. Hermes plugins install as
// "metadata-only" lucky plugins: provides=[], entry set to a no-op
// stub. MCP server entries from `mcpServers:` go to mcp.json.

/** Parse command frontmatter via @mcp-b/agent-skills — same parser
 *  skill.ts already uses, so command descriptions match what the skill
 *  tool renders. */
function parseMdCommand(raw: string): { description: string; body: string } {
  const { properties, body } = parseSkillContent(raw);
  return { description: properties.description || "", body: body.trim() };
}

/** Translate a Claude Code plugin staging dir into lucky's format.
 *  Side-effects: writes synthetic plugin.json into staging, materialises
 *  skills + commands as workspaces/skills entries, merges MCP servers
 *  into mcp.json, cleans up unsupported subdirs. */
export function adaptClaudePlugin(stagingDir: string): AdaptedClaudePlugin {
  const claudeManifestPath = join(stagingDir, ".claude-plugin", "plugin.json");
  const raw = JSON.parse(readFileSync(claudeManifestPath, "utf-8"));
  const claude = ClaudePluginSchema.parse(raw);

  const warnings: string[] = [];
  const skillsDir = join(stagingDir, "skills");
  const commandsDir = join(stagingDir, "commands");
  const agentsDir = join(stagingDir, "agents");
  const hooksDir = join(stagingDir, "hooks");
  const lspDir = join(stagingDir, "lspServers");

  const hasSkills = existsSync(skillsDir);
  const hasCommands = existsSync(commandsDir);
  const hasMcpServers = !!claude.mcpServers && Object.keys(claude.mcpServers).length > 0;

  if (existsSync(agentsDir)) warnings.push(`Claude Code agents/ has no lucky analog — dropped (${claude.name})`);
  if (existsSync(hooksDir)) warnings.push(`Claude Code hooks/ has no lucky analog — dropped (${claude.name})`);
  if (existsSync(lspDir)) warnings.push(`Claude Code lspServers/ has no lucky analog — dropped (${claude.name})`);

  // Materialise skills/<n>/SKILL.md → workspaces/skills/plugin-<p>-<n>/
  if (hasSkills) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillMd = join(skillsDir, entry.name, "SKILL.md");
      if (!existsSync(skillMd)) continue;
      const targetDir = join(SKILLS_DIR(), `plugin-${claude.name}-${entry.name}`);
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "SKILL.md"), readFileSync(skillMd, "utf-8"));
      writeFileSync(join(targetDir, ".skill-source.json"), JSON.stringify({
        source: `plugin:${claude.name}:${entry.name}`,
        installedAt: Date.now(),
      }));
    }
  }

  // Materialise commands/<c>.md → skill (so /skill list sees it) + collect
  // for TUI command registration.
  const commands: ClaudeCommand[] = [];
  if (hasCommands) {
    for (const entry of readdirSync(commandsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const cmdName = entry.name.replace(/\.md$/, "");
      const raw = readFileSync(join(commandsDir, entry.name), "utf-8");
      const { description, body } = parseMdCommand(raw);
      const targetDir = join(SKILLS_DIR(), `plugin-${claude.name}-cmd-${cmdName}`);
      mkdirSync(targetDir, { recursive: true });
      writeFileSync(join(targetDir, "SKILL.md"), raw);
      writeFileSync(join(targetDir, ".skill-source.json"), JSON.stringify({
        source: `plugin:${claude.name}:cmd:${cmdName}`,
        installedAt: Date.now(),
      }));
      commands.push({
        name: cmdName,
        description: description || `Plugin command: ${cmdName}`,
        body,
        source: claude.name,
      });
    }
  }

  // MCP servers → merge into ~/.lucky/mcp.json (existing MCP client picks them up).
  let mcpServersWritten = 0;
  if (hasMcpServers) {
    let existing: any = { servers: [], disabled: [] };
    if (existsSync(MCP_FILE())) {
      try { existing = JSON.parse(readFileSync(MCP_FILE(), "utf-8")); } catch {}
    }
    existing.servers = Array.isArray(existing.servers) ? existing.servers : [];
    existing.disabled = Array.isArray(existing.disabled) ? existing.disabled : [];
    for (const [name, spec] of Object.entries(claude.mcpServers!)) {
      const entry = spec as any;
      const ipcEntry: any = {
        id: `plugin-${claude.name}-${name}`,
        name: `${claude.name}:${name}`,
      };
      if (entry.command) {
        ipcEntry.command = entry.command;
        ipcEntry.args = entry.args ?? [];
        if (entry.env) ipcEntry.env = entry.env;
      } else if (entry.url) {
        ipcEntry.url = entry.url;
        if (entry.type) ipcEntry.type = entry.type;
      } else {
        warnings.push(`MCP server "${name}" in ${claude.name} has neither command nor url — skipped`);
        continue;
      }
      existing.servers.push(ipcEntry);
      mcpServersWritten++;
    }
    writeFileSync(MCP_FILE(), JSON.stringify(existing, null, 2));
  }

  // Drop unsupported subdirs from staging so they don't pollute the plugin dir.
  for (const dir of [agentsDir, hooksDir, lspDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }

  // Synthetic lucky plugin.json — provides=["skill"] if there's any skill-shaped
  // content. Pure-MCP-only plugins don't need a provides slot.
  const provides: string[] = [];
  if (hasSkills || hasCommands) provides.push("skill");

  return {
    syntheticManifest: {
      name: claude.name,
      version: claude.version ?? "0.0.0",
      provides,
      entry: "index.js",
      ...(claude.description ? { description: claude.description } : {}),
    },
    commands,
    mcpServersWritten,
    warnings,
  };
}

// ── Hermes ──

/** True when `stagingDir` carries a Hermes plugin manifest at root
 *  (`plugin.yaml`). Hermes also supports nested manifests under
 *  `hermes-plugins/<name>/plugin.yaml` — handle both via the `nestedPath`
 *  argument when the fetcher points at a monorepo root. */
export function isHermesPlugin(stagingDir: string): boolean {
  if (existsSync(join(stagingDir, "plugin.yaml"))) return true;
  const nested = join(stagingDir, "hermes-plugins");
  if (!existsSync(nested)) return false;
  for (const e of readdirSync(nested, { withFileTypes: true })) {
    if (e.isDirectory() && existsSync(join(nested, e.name, "plugin.yaml"))) return true;
  }
  return false;
}

/** Extract top-level fields from a Hermes plugin.yaml. Uses the `yaml`
 *  package (already in deps transitively) instead of a hand-rolled
 *  regex parser — YAML has edge cases the regex version gets wrong. */
function readHermesManifest(path: string): { name?: string; version?: string; description?: string; mcpServers?: Record<string, any> } {
  const raw = YAML.parse(readFileSync(path, "utf-8")) ?? {};
  return {
    name: raw.name,
    version: raw.version,
    description: raw.description,
    mcpServers: raw.mcpServers,
  };
}

/** Translate a Hermes plugin into lucky's format. Same mapping rules
 *  as Claude Code (MCP servers → mcp.json, agents/hooks dropped), but
 *  Hermes has no `commands/` or `skills/` subdirs — the plugin is
 *  Python code only. The Python entry is dropped with a warning;
 *  metadata becomes a synthetic plugin.json with provides=[]. */
export function adaptHermesPlugin(stagingDir: string): AdaptedClaudePlugin {
  let manifestPath = join(stagingDir, "plugin.yaml");
  if (!existsSync(manifestPath)) {
    const nested = join(stagingDir, "hermes-plugins");
    for (const e of readdirSync(nested, { withFileTypes: true })) {
      if (e.isDirectory() && existsSync(join(nested, e.name, "plugin.yaml"))) {
        manifestPath = join(nested, e.name, "plugin.yaml");
        break;
      }
    }
  }
  const meta = readHermesManifest(manifestPath);
  const name = meta.name || basename(stagingDir);
  const warnings: string[] = [];
  warnings.push(`Hermes plugin "${name}" uses Python — Node can't import Python, plugin installs as metadata-only (entry dropped)`);

  // Hermes may declare MCP servers via `mcpServers:` block. Merge into mcp.json.
  let mcpServersWritten = 0;
  const mcpServers = meta.mcpServers;
  if (mcpServers && typeof mcpServers === "object") {
    let existing: any = { servers: [], disabled: [] };
    if (existsSync(MCP_FILE())) {
      try { existing = JSON.parse(readFileSync(MCP_FILE(), "utf-8")); } catch {}
    }
    existing.servers = Array.isArray(existing.servers) ? existing.servers : [];
    existing.disabled = Array.isArray(existing.disabled) ? existing.disabled : [];
    for (const [srvName, spec] of Object.entries(mcpServers as Record<string, any>)) {
      const entry = spec as any;
      const ipcEntry: any = {
        id: `plugin-${name}-${srvName}`,
        name: `${name}:${srvName}`,
      };
      if (entry.command) {
        ipcEntry.command = entry.command;
        ipcEntry.args = entry.args ?? [];
        if (entry.env) ipcEntry.env = entry.env;
      } else if (entry.url) {
        ipcEntry.url = entry.url;
        if (entry.type) ipcEntry.type = entry.type;
      }
      existing.servers.push(ipcEntry);
      mcpServersWritten++;
    }
    writeFileSync(MCP_FILE(), JSON.stringify(existing, null, 2));
  }

  // Synthetic plugin.json — metadata-only, no JS entry, no provides.
  return {
    syntheticManifest: {
      name,
      version: meta.version ?? "0.0.0",
      provides: [],
      entry: "index.js",
      ...(meta.description ? { description: String(meta.description) } : {}),
    },
    commands: [],
    mcpServersWritten,
    warnings,
  };
}