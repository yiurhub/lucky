/** Plugin loader — scans ~/.lucky/plugins/<name>/, detects each capability
 *  from the dir layout + manifest (+ entry import for code caps), and
 *  registers it. Declarative caps (skill/commands/mcp) need no code; code
 *  caps (tools/memory-provider) import the manifest's `entry` and duck-type
 *  the export. Per-cap isolation: one cap throwing never skips the others;
 *  a plugin-level failure never throws — broken plugins are logged and
 *  skipped (same posture as mcp-client.ts: an optional source never blocks
 *  startup). */

import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";
import { getLuckyDir } from "@/config/index.js";
import { config as loadConfigSingleton, loadConfig, writeConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";
import { DEFAULT_SESSION } from "@/agents/state.js";
import { registerProvider, getActiveProvider, activateProvider, deactivateProvider, type MemoryProvider } from "./providers/memory-provider.js";
import type { StructuredTool } from "@langchain/core/tools";
import { readPluginManifest, detectPluginFormat, type PluginManifest, type PluginCommand, type PluginCore } from "./plugin-types.js";

// Built-in providers — importing them fires their self-registration
// (last writer wins; community plugins override). Centralised here so
// bootstrap stays free of concrete-provider imports.
import "./providers/mem0-provider.js";

const log = logger("plugin-loader");

const PLUGINS_DIR = join(getLuckyDir(), "plugins");

/** Duck-typed MemoryProvider probe — `instanceof` is unreliable across
 *  ESM realm boundaries (the plugin was imported in a different module
 *  graph), so we ask the shape instead. */
function looksLikeMemoryProvider(x: unknown): x is MemoryProvider {
  return !!x && typeof (x as any).name === "function" && typeof (x as any).is_available === "function" && typeof (x as any).initialize === "function";
}

/** Parse commands/*.md into PluginCommand[]; a command with an empty body
 *  (the body IS the prompt) is skipped so the dispatcher never fires "". */
async function parsePluginCommands(cmdsDir: string, name: string): Promise<PluginCommand[]> {
  const cmds: PluginCommand[] = [];
  const { parseSkillContent } = await import("@mcp-b/agent-skills");
  for (const entry of readdirSync(cmdsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const cmdName = entry.name.replace(/\.md$/, "");
    const raw = readFileSync(join(cmdsDir, entry.name), "utf-8");
    // parseSkillContent validates SKILL frontmatter (requires `name`); a
    // Claude-style command .md may carry only `description` (its name is the
    // filename), so a parse failure falls back to a frontmatter strip.
    let description = "";
    let body = "";
    try {
      const parsed = parseSkillContent(raw);
      description = parsed.properties.description ?? "";
      body = parsed.body;
    } catch {
      const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
      if (m) {
        const desc = m[1].match(/^description:\s*(.+)$/m);
        description = desc?.[1]?.trim() ?? "";
        body = m[2];
      } else body = raw;
    }
    const trimmed = body.trim();
    if (!trimmed) { log.warn({ plugin: name, cmd: cmdName }, "command has empty body — skipped"); continue; }
    cmds.push({ name: cmdName, description: description || `Plugin command: ${cmdName}`, body: trimmed, source: name });
  }
  return cmds;
}

/** Load every plugin in ~/.lucky/plugins/. Returns the count of plugins that
 *  registered at least one capability. Never throws. */
export async function loadPlugins(): Promise<number> {
  if (!existsSync(PLUGINS_DIR)) return 0;
  const names = readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  let loaded = 0;
  for (const name of names) {
    if ((await loadPlugin(name)).length > 0) loaded++;
  }
  return loaded;
}

/** Load a single plugin by name: detect each capability from the dir +
 *  manifest (+ entry import for code caps) and register it. Per-cap
 *  isolation — one cap throwing never skips its siblings. Returns the cap
 *  names that registered. Called by loadPlugins() at boot and by install()
 *  to hot-load a freshly-installed plugin into the running process. */
export async function loadPlugin(name: string): Promise<string[]> {
  const dir = join(PLUGINS_DIR, name);
  const format = detectPluginFormat(dir);
  if (format === "python") {
    log.warn({ plugin: name }, "Python plugins are not supported directly — wrap as an MCP server via `lucky mcp add` (e.g. python -m your_pkg as the stdio command)");
    return [];
  }
  const manifest = readPluginManifest(dir);
  const registered: string[] = [];

  // ── declarative caps: dir layout + manifest, no code import ──

  // skill: the plugin dir is the skill source of truth. Register a skills/
  // subdir and/or a root SKILL.md as separate roots; skill.ts scans them live.
  const skillsSubdir = join(dir, "skills");
  const rootSkill = join(dir, "SKILL.md");
  if (existsSync(skillsSubdir) || existsSync(rootSkill)) {
    try {
      const { registerSkillRoot } = await import("@/services/skill.js");
      if (existsSync(skillsSubdir)) registerSkillRoot(`plugin:${name}`, skillsSubdir);
      if (existsSync(rootSkill)) registerSkillRoot(`plugin:${name}`, dir);
      registered.push("skill");
    } catch (e: any) {
      log.warn({ plugin: name, cap: "skill", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // commands: commands/<c>.md parsed at boot; the TUI dispatches /<c>.
  const cmdsDir = join(dir, "commands");
  if (existsSync(cmdsDir)) {
    try {
      const cmds = await parsePluginCommands(cmdsDir, name);
      if (cmds.length) {
        const { registerPluginCommands } = await import("@/services/commands.js");
        registerPluginCommands(cmds);
        registered.push("commands");
      } else {
        log.warn({ plugin: name }, "commands/ present but no non-empty *.md — skipped");
      }
    } catch (e: any) {
      log.warn({ plugin: name, cap: "commands", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // mcp: servers travel in the manifest (plugin.json or .claude-plugin/plugin.json).
  const servers = manifest?.mcpServers;
  if (servers && Object.keys(servers).length > 0) {
    try {
      const { registerPluginMcpServers } = await import("@/services/mcp-client.js");
      // Specs register synchronously; the per-server connect (up to a 30s
      // handshake) runs in the background so a slow server doesn't gate
      // later plugins. Tools sync on the next agent turn.
      void registerPluginMcpServers(name, servers);
      registered.push("mcp");
    } catch (e: any) {
      log.warn({ plugin: name, cap: "mcp", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // ── code caps: import the declared entry and duck-type the export ──
  // Entry is optional — declarative plugins have none, so they never trigger
  // an import and never hit a spurious "entry not found".
  if (manifest?.entry) {
    const entryPath = join(dir, manifest.entry);
    if (!existsSync(entryPath)) {
      log.warn({ plugin: name, entry: manifest.entry }, "declared entry not found");
    } else {
      try {
        // Windows ESM quirk: `await import("/abs/path")` fails with
        // ERR_UNSUPPORTED_ESM_URL_SCHEME — wrap as a file:// URL.
        const mod: any = await import(pathToFileURL(entryPath).href);
        const exported = mod.default ?? mod;
        const instance = typeof exported === "function" ? new exported() : exported;
        if (!instance) {
          log.warn({ plugin: name }, "entry has no default export");
        } else {
          const core: PluginCore = {
            config: loadConfigSingleton,
            loadConfig,
            writeConfig,
            log: (tag: string) => logger(`plugin:${name}:${tag}`),
            DEFAULT_SESSION,
            injectedAt: Date.now(),
          };
          if (typeof instance.injectCore === "function") instance.injectCore(core);

          if (looksLikeMemoryProvider(instance)) {
            registerProvider(instance);
            registered.push("memory-provider");
          }
          if (typeof instance.getTools === "function") {
            try {
              const tools: StructuredTool[] = await instance.getTools();
              if (tools.length) {
                const { registerPluginTools } = await import("@/agents/tools.js");
                registerPluginTools(tools);
                registered.push("tools");
              } else {
                log.warn({ plugin: name }, "getTools() returned []");
              }
            } catch (e: any) {
              log.warn({ plugin: name, err: e?.message ?? String(e) }, "getTools() threw — tools skipped");
            }
          }
        }
      } catch (e: any) {
        log.warn({ plugin: name, err: e?.message ?? String(e) }, "entry import failed — code caps skipped");
      }
    }
  }

  if (registered.length) log.info({ plugin: name, format, caps: registered }, "loaded plugin");
  return registered;
}

/** Re-exported for callers that want to check whether any provider is
 *  active — keeps the bootstrap call site short. */
export function hasActiveProvider(): boolean {
  return getActiveProvider() !== null;
}

/** Activate the configured provider (config.memory.provider), probe its
 *  availability, and register its tools. Called from the memory-stack
 *  phase after loadPlugins() has populated the registry and initMemory()
 *  has been called (which initialises the active provider). */
export async function initProvider(): Promise<boolean> {
  const name = loadConfig().memory?.provider;
  if (!name) return false;
  if (!activateProvider(name)) {
    log.warn({ name }, "configured provider not in registry — install via `lucky plugin install`");
    return false;
  }
  const p = getActiveProvider()!;
  if (!(await p.is_available())) {
    deactivateProvider();
    return false;
  }
  try {
    await p.initialize();
    const { registerProviderTools } = await import("@/agents/tools.js");
    registerProviderTools(p);
    return true;
  } catch (e: any) {
    log.warn({ name, err: e?.message ?? String(e) }, "provider init/tool registration failed");
    deactivateProvider();
    return false;
  }
}
