/** Claude Code / Hermes plugin adapter.
 *
 *  Translates a non-canonical plugin manifest into lucky's model. Writes ONLY
 *  a synthetic lucky `plugin.json` (declaring `provides`) into staging — no
 *  skills/commands are materialised; the loader reads the plugin's own dirs
 *  at load time. MCP servers travel in the manifest's `mcpServers` field and
 *  are registered in-memory by the loader (nothing is written to mcp.json —
 *  that file stays the user's manual settings layer).
 *
 *    skills/<n>/SKILL.md   → loader registers plugins/<p>/skills as a skill root
 *    commands/<c>.md       → loader registers plugins/<p>/commands at boot
 *    mcpServers            → loader registers plugins/<p> MCP servers in-memory
 *    agents/ | hooks/ | lspServers/   → no lucky analog — dropped with a warn. */

import { existsSync, readdirSync, readFileSync, rmSync } from "fs";
import { basename, join } from "path";
import { z } from "zod";
import YAML from "yaml";
import logger from "@/utils/logger.js";

const log = logger("plugin-adapter");

const ClaudePluginSchema = z.object({
  name: z.string(),
  version: z.string().optional().default("0.0.0"),
  description: z.string().optional(),
  mcpServers: z.record(z.string(), z.any()).optional(),
}).passthrough();

export interface AdaptedClaudePlugin {
  syntheticManifest: {
    name: string;
    version: string;
    provides: string[];
    entry: string;
    description?: string;
    mcpServers?: Record<string, unknown>;
  };
  warnings: string[];
}

/** True when `stagingDir` carries a Claude Code plugin manifest. */
export function isClaudePlugin(stagingDir: string): boolean {
  return existsSync(join(stagingDir, ".claude-plugin", "plugin.json"));
}

// ── Hermes adapter ────────────────────────────────────────────────
// Hermes uses `plugin.yaml` + a Python `register(ctx)` function. Node
// can't import Python — the adapter extracts metadata only and drops
// the Python entry with a warning. Hermes plugins install as
// "metadata-only" lucky plugins: provides=[], entry set to a no-op
// stub.

/** Translate a Claude Code plugin staging dir into lucky's format.
 *  Side-effects: writes synthetic plugin.json into staging, cleans up
 *  unsupported subdirs. Skills/commands stay in place for the loader to
 *  scan; MCP servers travel in the manifest for the loader to register. */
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

  // Drop unsupported subdirs from staging so they don't pollute the plugin dir.
  for (const dir of [agentsDir, hooksDir, lspDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }

  // Synthetic lucky plugin.json — `provides` lists each capability the loader
  // wires up. MCP servers travel in `mcpServers` (Claude Code's field names
  // match McpServerSchema verbatim, so they pass through untransformed).
  const provides: string[] = [];
  if (hasSkills) provides.push("skill");
  if (hasCommands) provides.push("commands");
  if (hasMcpServers) provides.push("mcp");

  return {
    syntheticManifest: {
      name: claude.name,
      version: claude.version ?? "0.0.0",
      provides,
      entry: "index.js",
      ...(claude.description ? { description: claude.description } : {}),
      ...(hasMcpServers ? { mcpServers: claude.mcpServers as Record<string, unknown> } : {}),
    },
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
 *  as Claude Code (MCP servers → manifest.mcpServers, agents/hooks
 *  dropped), but Hermes has no `commands/` or `skills/` subdirs — the
 *  plugin is Python code only. The Python entry is dropped with a
 *  warning; metadata becomes a synthetic plugin.json (provides=["mcp"]
 *  only when it declares servers). */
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

  const mcpServers = meta.mcpServers;
  const hasMcpServers = !!mcpServers && typeof mcpServers === "object" && Object.keys(mcpServers).length > 0;
  const provides: string[] = [];
  if (hasMcpServers) provides.push("mcp");

  return {
    syntheticManifest: {
      name,
      version: meta.version ?? "0.0.0",
      provides,
      entry: "index.js",
      ...(meta.description ? { description: String(meta.description) } : {}),
      ...(hasMcpServers ? { mcpServers: mcpServers as Record<string, unknown> } : {}),
    },
    warnings,
  };
}
