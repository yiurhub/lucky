/** Plugin loader — scans ~/.lucky/plugins/<name>/, imports each plugin's
 *  entry, injects a PluginCore handle, then dispatches by `provides`:
 *    - memory-provider → registerProvider(instance)
 *    - tools          → registerPluginTools(getTools?.() ?? default[])
 *    - skill          → registerSkillRoot (plugin dir is the skill source)
 *    - commands       → registerPluginCommands (commands/*.md parsed at boot)
 *    - mcp            → registerPluginMcpServers (manifest.mcpServers, in-memory)
 *
 *  Loader failures are SKIPPED — a broken plugin must not block the
 *  agent (same posture as mcp-client.ts: a missing/broken optional
 *  source never blocks startup). */

import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";
import { getLuckyDir } from "@/config/index.js";
import { config as loadConfigSingleton, loadConfig, writeConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";
import { DEFAULT_SESSION } from "@/agents/state.js";
import { registerProvider, getActiveProvider, activateProvider, deactivateProvider, type MemoryProvider } from "./providers/memory-provider.js";
import type { StructuredTool } from "@langchain/core/tools";
import { PluginManifestSchema, type PluginManifest, type PluginCommand } from "./plugin-types.js";

// Built-in providers — importing them fires their self-registration
// (last writer wins; community plugins override). Centralised here so
// bootstrap stays free of concrete-provider imports.
import "./providers/mem0-provider.js";

const log = logger("plugin-loader");

/** Per-spec Zod schema. Re-declared here so the loader doesn't depend on
 *  plugin-install.ts (which uses the same shape but in a different
 *  runtime context). Keep in sync with the schema in plugin-install.ts. */

/** Injected into each plugin instance after instantiation. Plugins
 *  reference core services through this — they cannot `import "@/..."`
 *  because the loader runs outside tsconfig's path-alias resolution. */
export interface PluginCore {
  /** Same singleton as `@/config/index.js`'s default export. */
  config: ReturnType<typeof loadConfig>;
  loadConfig: typeof loadConfig;
  writeConfig: typeof writeConfig;
  /** Pino logger tagged with `tag` — replaces `@/utils/logger.js`'s default. */
  log: (tag: string) => ReturnType<typeof logger>;
  DEFAULT_SESSION: string;
  injectedAt: number;
}

const PLUGINS_DIR = join(getLuckyDir(), "plugins");

function readManifest(name: string): PluginManifest | null {
  const dir = join(PLUGINS_DIR, name);
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
    return PluginManifestSchema.parse(raw);
  } catch (e: any) {
    log.warn({ plugin: name, err: e?.message }, "manifest parse failed");
    return null;
  }
}

/** Duck-typed MemoryProvider probe — `instanceof` is unreliable across
 *  ESM realm boundaries (the plugin was imported in a different module
 *  graph), so we ask the shape instead. */
function looksLikeMemoryProvider(x: unknown): x is MemoryProvider {
  return !!x && typeof (x as any).name === "function" && typeof (x as any).is_available === "function" && typeof (x as any).initialize === "function";
}

/** Load every plugin in ~/.lucky/plugins/. Returns the count of
 *  successfully-loaded plugins for logging. Never throws — broken
 *  plugins are logged and skipped. */
export async function loadPlugins(): Promise<number> {
  if (!existsSync(PLUGINS_DIR)) return 0;
  const names = readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  let loaded = 0;
  for (const name of names) {
    if (await loadPlugin(name)) loaded++;
  }
  return loaded;
}

/** Load a single plugin by name: read its manifest, import the entry, inject
 *  PluginCore, and register each declared capability. One cap throwing never
 *  skips its siblings; a plugin-level failure never throws. Returns true when
 *  at least one capability registered. Called by loadPlugins() at boot and by
 *  install() to hot-load a freshly-installed plugin into the running process. */
export async function loadPlugin(name: string): Promise<boolean> {
  const manifest = readManifest(name);
  if (!manifest) return false;

  const entryPath = join(PLUGINS_DIR, name, manifest.entry);
  if (!existsSync(entryPath)) {
    log.warn({ plugin: name, entry: manifest.entry }, "entry not found");
    return false;
  }

  try {
    // Windows ESM quirk: `await import("/abs/path")` fails with
    // ERR_UNSUPPORTED_ESM_URL_SCHEME — wrap as a file:// URL.
    const url = pathToFileURL(entryPath).href;
    const mod: any = await import(url);
    const exported = mod.default ?? mod;
    const instance = typeof exported === "function" ? new exported() : exported;
    if (!instance) { log.warn({ plugin: name }, "no default export"); return false; }

    const core: PluginCore = {
      config: loadConfigSingleton,
      loadConfig,
      writeConfig,
      log: (tag: string) => logger(`plugin:${name}:${tag}`),
      DEFAULT_SESSION,
      injectedAt: Date.now(),
    };
    if (typeof instance.injectCore === "function") instance.injectCore(core);

    let caps = 0;
    // Per-cap isolation: one capability throwing must not skip the plugin's
    // other capabilities. applyCap registers a single cap and returns true on
    // success; a failed/thrown cap is caught by the loop below, not its siblings.
    const applyCap = async (cap: string): Promise<boolean> => {
      if (cap === "memory-provider") {
        if (!looksLikeMemoryProvider(instance)) { log.warn({ plugin: name }, "provides memory-provider but shape doesn't match"); return false; }
        registerProvider(instance);
        log.info({ plugin: name, capabilities: manifest.capabilities?.memory }, "loaded plugin [memory-provider]");
        return true;
      } else if (cap === "tools") {
        const tools: StructuredTool[] = typeof instance.getTools === "function"
          ? await instance.getTools()
          : Array.isArray(instance) ? instance : [];
        if (!tools.length) { log.warn({ plugin: name }, "provides tools but getTools() returned []"); return false; }
        const { registerPluginTools } = await import("@/agents/tools.js");
        registerPluginTools(tools);
        log.info({ plugin: name, count: tools.length }, "loaded plugin [tools]");
        return true;
      } else if (cap === "skill") {
        // The plugin dir is the skill source of truth. Register its
        // skills/ subdir (multi-skill) and/or its own root (root-level
        // SKILL.md) as skill roots — skill.ts scans them live, so edits
        // land next turn with no materialisation.
        const { registerSkillRoot } = await import("@/services/skill.js");
        const skillsSubdir = join(PLUGINS_DIR, name, "skills");
        if (existsSync(skillsSubdir)) registerSkillRoot(`plugin:${name}`, skillsSubdir);
        if (existsSync(join(PLUGINS_DIR, name, "SKILL.md"))) registerSkillRoot(`plugin:${name}`, join(PLUGINS_DIR, name));
        log.info({ plugin: name }, "loaded plugin [skill]");
        return true;
      } else if (cap === "commands") {
        // commands/<c>.md is the source of truth — parse each at boot and
        // register the set; the TUI dispatches /<c> by sending the body as
        // the next user message (Claude Code `/` semantics). No materialisation.
        const cmdsDir = join(PLUGINS_DIR, name, "commands");
        const cmds: PluginCommand[] = [];
        if (existsSync(cmdsDir)) {
          const { parseSkillContent } = await import("@mcp-b/agent-skills");
          for (const entry of readdirSync(cmdsDir, { withFileTypes: true })) {
            if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
            const cmdName = entry.name.replace(/\.md$/, "");
            const raw = readFileSync(join(cmdsDir, entry.name), "utf-8");
            // parseSkillContent validates SKILL frontmatter (requires `name`);
            // a Claude-style command .md may carry only `description` (its name
            // is the filename), so a parse failure must not abort the whole
            // plugin's load — fall back to a hand-written frontmatter strip.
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
            // An empty body is a malformed command (the body IS the prompt);
            // skip it so the dispatcher never invokes the agent with "".
            if (!trimmed) { log.warn({ plugin: name, cmd: cmdName }, "command has empty body — skipped"); continue; }
            cmds.push({
              name: cmdName,
              description: description || `Plugin command: ${cmdName}`,
              body: trimmed,
              source: name,
            });
          }
        }
        if (!cmds.length) { log.warn({ plugin: name }, "provides commands but commands/*.md is empty/missing"); return false; }
        const { registerPluginCommands } = await import("@/services/commands.js");
        registerPluginCommands(cmds);
        log.info({ plugin: name, count: cmds.length }, "loaded plugin [commands]");
        return true;
      } else if (cap === "mcp") {
        // MCP servers travel in the manifest (plugin-adapter put them there);
        // register them in-memory — the loader never writes mcp.json. Each
        // server connects via the existing connectServer primitive.
        const servers = manifest.mcpServers;
        if (!servers || !Object.keys(servers).length) {
          log.warn({ plugin: name }, "provides mcp but mcpServers is empty/missing");
          return false;
        }
        const { registerPluginMcpServers } = await import("@/services/mcp-client.js");
        // Specs register synchronously; the per-server connect (up to a 30s
        // handshake) runs in the background so a slow MCP server doesn't gate
        // later plugins' skills/commands. Tools sync on the next agent turn.
        void registerPluginMcpServers(name, servers);
        log.info({ plugin: name, count: Object.keys(servers).length }, "loaded plugin [mcp]");
        return true;
      }
      return false;
    };
    for (const cap of manifest.provides) {
      try {
        if (await applyCap(cap)) caps++;
      } catch (e: any) {
        log.warn({ plugin: name, cap, err: e?.message ?? String(e) }, "capability load failed — skipped");
      }
    }
    return caps > 0;
  } catch (e: any) {
    log.warn({ plugin: name, err: e?.message ?? String(e) }, "plugin load failed");
    return false;
  }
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