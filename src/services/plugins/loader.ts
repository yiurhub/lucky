/** Plugin loader — scans ~/.lucky/plugins/<name>/, detects each capability
 *  from the dir layout + manifest (+ entry import for code caps), and
 *  registers it. Declarative caps (skill/commands/mcp) need no code; code
 *  caps (tools/memory-provider) import the manifest's `entry` and duck-type
 *  the export. Per-cap isolation: one cap throwing never skips the others;
 *  a plugin-level failure never throws — broken plugins are logged and
 *  skipped (same posture as mcp-client.ts: an optional source never blocks
 *  startup). */

import { existsSync, readdirSync, readFileSync } from "fs";
import { join, basename } from "path";
import { pathToFileURL, fileURLToPath } from "url";
import { getLuckyDir } from "@/config/index.js";
import { config as loadConfigSingleton, loadConfig, writeConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";
import { registerProvider, getActiveProvider, activateProvider, deactivateProvider, type MemoryProvider } from "../providers/memory/provider.js";
import type { StructuredTool } from "@langchain/core/tools";
import { readPluginManifest, detectPluginFormat, type PluginManifest, type PluginCommand, type PluginCore } from "./types.js";

const log = logger("plugin-loader");

const PLUGINS_DIR = join(getLuckyDir(), "plugins");
const PLUGINS_DATA_DIR = join(getLuckyDir(), "plugins-data");
/** Builtin plugins ship under src/plugins/ — resolved relative to this file
 *  (src/services/plugins/loader.ts → ../../plugins/), so the path holds under
 *  tsx-from-source AND a built dist/. The loader DISCOVERS them here (manifest
 *  scan) instead of hardcoding provider imports. */
export const BUILTIN_PLUGINS_DIR = fileURLToPath(new URL("../../plugins/", import.meta.url));

/** Read+parse a JSON file, or undefined when absent/unparseable. Used for
 *  hooks configs that may live at a few conventional paths. */
function readJsonIfExists(file: string): unknown | undefined {
  if (!existsSync(file)) return undefined;
  try { return JSON.parse(readFileSync(file, "utf-8")); } catch { return undefined; }
}

/** Resolve a plugin's hooks config from its declaration: a manifest path (or
 *  path-list, merged), an inline manifest record, or — when nothing is declared
 *  — the conventional `hooks/hooks.json` / root `hooks.json`. undefined when no
 *  hooks are present. */
function resolveHooksConfig(dir: string, manifest: PluginManifest | null): unknown {
  const declared = manifest?.hooks;
  if (typeof declared === "string") return readJsonIfExists(join(dir, declared));
  if (Array.isArray(declared)) {
    const merged: Record<string, unknown> = {};
    for (const p of declared) Object.assign(merged, readJsonIfExists(join(dir, p)) ?? {});
    return Object.keys(merged).length ? merged : undefined;
  }
  if (declared && typeof declared === "object") return declared;
  return readJsonIfExists(join(dir, "hooks", "hooks.json")) ?? readJsonIfExists(join(dir, "hooks.json"));
}

/** Merge a plugin's declared userConfig defaults with values the user stored
 *  in `config.plugins.pluginConfigs[name]`. Stored wins; absent keys fall back
 *  to the declared default and are omitted when neither is set. */
function effectiveUserConfig(name: string, manifest: PluginManifest | null): Record<string, unknown> {
  const declared = manifest?.userConfig;
  if (!declared) return {};
  const stored = (loadConfig().plugins?.pluginConfigs?.[name] ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, opt] of Object.entries(declared)) {
    if (key in stored) out[key] = stored[key];
    else if (opt.default !== undefined) out[key] = opt.default;
  }
  return out;
}

/** Warn once per load when a declared required userConfig key has neither a
 *  stored value nor a default — the plugin likely can't function without it. */
function warnMissingUserConfig(name: string, manifest: PluginManifest | null): void {
  const declared = manifest?.userConfig;
  if (!declared) return;
  const stored = (loadConfig().plugins?.pluginConfigs?.[name] ?? {}) as Record<string, unknown>;
  for (const [key, opt] of Object.entries(declared)) {
    if (opt.required && !(key in stored) && opt.default === undefined) {
      log.warn({ plugin: name, key }, "required userConfig not set — configure via `lucky plugin config`");
    }
  }
}

/** Duck-typed MemoryProvider probe — `instanceof` is unreliable across
 *  ESM realm boundaries (the plugin was imported in a different module
 *  graph), so we ask the shape instead. `name` is a getter declared on
 *  the ABC, so it lives on a parent prototype; walk the chain until we
 *  find the descriptor (or give up). */
function looksLikeMemoryProvider(x: unknown): x is MemoryProvider {
  if (!x) return false;
  let proto = Object.getPrototypeOf(x);
  let nameIsGetter = false;
  while (proto && proto !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(proto, "name");
    if (desc && typeof desc.get === "function") { nameIsGetter = true; break; }
    proto = Object.getPrototypeOf(proto);
  }
  return (
    nameIsGetter &&
    typeof (x as any).is_available === "function" &&
    typeof (x as any).initialize === "function" &&
    typeof (x as any).getToolSchemas === "function"
  );
}

/** Resolve a manifest `entry` to an on-disk file. A ".js" entry that is absent
 *  falls back to its ".ts" sibling — the same manifest then works under
 *  tsx-from-source (entry ships as .ts) and a built dist/ (entry is .js). */
function resolveEntryPath(dir: string, entry: string): string | null {
  const direct = join(dir, entry);
  if (existsSync(direct)) return direct;
  if (entry.endsWith(".js")) {
    const ts = direct.slice(0, -3) + ".ts";
    if (existsSync(ts)) return ts;
  }
  return null;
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

/** Load a plugin from an explicit dir + name: detect each capability from
 *  the dir + manifest (+ entry import for code caps) and register it. Per-cap
 *  isolation — one cap throwing never skips its siblings. Returns the cap
 *  names that registered. Shared by the user-plugin scan (loadPlugin) and the
 *  builtin discovery (loadBuiltinPlugins) so both paths load identically;
 *  callers own the enable gate + format policy. */
async function loadPluginDir(dir: string, name: string): Promise<string[]> {
  const format = detectPluginFormat(dir);
  const manifest = readPluginManifest(dir);
  const registered: string[] = [];
  warnMissingUserConfig(name, manifest);

  // Hermes-style `pip_dependencies` is parsed but unsupported. lucky never
  // invokes a package manager; surface the warning at load time so the
  // author sees why their plugin's deps won't auto-install. Plugin code
  // is still allowed to import pre-bundled node_modules — only the
  // auto-installer is gated.
  if (manifest?.pip_dependencies?.length) {
    log.warn({ plugin: name, deps: manifest.pip_dependencies }, "plugin declares pip_dependencies — lucky does not auto-install; bundle deps in plugin's node_modules or expose via an MCP server");
  }

  // ── declarative caps: dir layout + manifest, no code import ──

  // skill: the plugin dir is the skill source of truth. Register a skills/
  // subdir and/or a root SKILL.md as separate roots; skill.ts scans them live.
  const skillsSubdir = join(dir, "skills");
  const rootSkill = join(dir, "SKILL.md");
  if (existsSync(skillsSubdir) || existsSync(rootSkill)) {
    try {
      const { registerSkillRoot } = await import("@/services/skills/skill.js");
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
        const { registerPluginCommands } = await import("@/services/plugins/commands.js");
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
      const { registerPluginMcpServers } = await import("@/services/mcp/index.js");
      // Specs register synchronously; the per-server connect (up to a 30s
      // handshake) runs in the background so a slow server doesn't gate
      // later plugins. Tools sync on the next agent turn.
      void registerPluginMcpServers(name, servers);
      registered.push("mcp");
    } catch (e: any) {
      log.warn({ plugin: name, cap: "mcp", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // agents: agents/*.md (or a manifest-declared path) → dispatchable templates.
  // The subagent tool spawns a seeded nested invoke for a template by name.
  const agentsPath = typeof manifest?.agents === "string" ? join(dir, manifest.agents) : join(dir, "agents");
  if (existsSync(agentsPath)) {
    try {
      const { registerPluginAgents } = await import("@/services/plugins/agents.js");
      registerPluginAgents(name, agentsPath);
      registered.push("agents");
    } catch (e: any) {
      log.warn({ plugin: name, cap: "agents", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // hooks: hooks/hooks.json, root hooks.json, or a manifest path/list/inline
  // record → command-type lifecycle hooks fired by the graph nodes.
  const hooksConfig = resolveHooksConfig(dir, manifest);
  if (hooksConfig !== undefined) {
    try {
      const { registerPluginHooks } = await import("@/services/plugins/hooks.js");
      registerPluginHooks(name, hooksConfig);
      registered.push("hooks");
    } catch (e: any) {
      log.warn({ plugin: name, cap: "hooks", err: e?.message ?? String(e) }, "capability load failed — skipped");
    }
  }

  // ── code caps: import the declared entry and duck-type the export ──
  // Entry is optional — declarative plugins have none, so they never trigger
  // an import and never hit a spurious "entry not found".
  if (manifest?.entry) {
    const entryPath = resolveEntryPath(dir, manifest.entry);
    if (!entryPath) {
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
            dataDir: join(PLUGINS_DATA_DIR, name),
            userConfig: effectiveUserConfig(name, manifest),
          };
          if (typeof instance.injectCore === "function") instance.injectCore(core);

          // A memory-provider plugin is registered as a provider; its tools are
          // bound when it becomes the active provider (initProvider), so the
          // getTools branch is mutually exclusive — no duplicate tool names.
          if (looksLikeMemoryProvider(instance)) {
            registerProvider(instance);
            registered.push("memory-provider");
          } else if (typeof instance.getTools === "function") {
            try {
              const tools: StructuredTool[] = await instance.getTools();
              if (tools.length) {
                const { registerPluginTools } = await import("@/agents/core/tool-registry.js");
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

/** Load a single USER plugin by name (~/.lucky/plugins/<name>/). Owns the
 *  enable gate + Python-format policy; capability loading delegates to
 *  loadPluginDir. Called by loadPlugins() at boot and by install() to hot-load
 *  a freshly-installed plugin into the running process. */
export async function loadPlugin(name: string): Promise<string[]> {
  const dir = join(PLUGINS_DIR, name);
  // Enable gate: absent/true ⇒ load; explicit false ⇒ skip. A disabled plugin
  // contributes no caps (and disable() unregisters live ones), so neither the
  // agent nor the TUI see it until it is re-enabled.
  if (loadConfig().plugins?.enabledPlugins?.[name] === false) {
    log.debug({ plugin: name }, "plugin disabled — skipped");
    return [];
  }
  const format = detectPluginFormat(dir);
  if (format === "python") {
    log.warn({ plugin: name }, "Python plugins are not supported directly — wrap as an MCP server via `lucky mcp add` (e.g. python -m your_pkg as the stdio command)");
    return [];
  }
  return loadPluginDir(dir, name);
}

/** Structural readdir entry shape — avoids the Buffer-returning overload
 *  that `ReturnType<typeof readdirSync>` resolves to. */
type DirEntry = { name: string; isFile(): boolean; isDirectory(): boolean };

/** A directory is a plugin root when it directly holds a manifest
 *  (plugin.json / plugin.yaml / .claude-plugin/plugin.json). */
function isPluginRoot(entries: DirEntry[]): boolean {
  return entries.some((e) =>
    (e.isFile() && (e.name === "plugin.yaml" || e.name === "plugin.json")) ||
    (e.isDirectory() && e.name === ".claude-plugin"),
  );
}

/** Walk `root` and return every dir that directly holds a plugin manifest.
 *  Mirrors hermes scanning its plugins/ tree: category nesting (memory/, …)
 *  is free, and a plugin dir is never descended into. Shared with the
 *  install layer so the list view reports the same builtins the loader
 *  registers — never drift between the two. */
export function findBuiltinPluginDirs(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let entries: DirEntry[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (isPluginRoot(entries)) { out.push(dir); return; }
    for (const e of entries) {
      if (e.isDirectory() && e.name !== "node_modules") visit(join(dir, e.name));
    }
  };
  visit(root);
  return out;
}

/** Discover and load builtin plugins under src/plugins/ (BUILTIN_PLUGINS_DIR).
 *  Each plugin's manifest is read and its entry loaded through the SAME code-cap
 *  path as user plugins, so a builtin memory provider (mem0) is discovered and
 *  registered — never side-effect-imported. Builtins load before user plugins
 *  so the latter can override (last writer wins). Never throws. */
export async function loadBuiltinPlugins(): Promise<number> {
  if (!existsSync(BUILTIN_PLUGINS_DIR)) return 0;
  let loaded = 0;
  for (const dir of findBuiltinPluginDirs(BUILTIN_PLUGINS_DIR)) {
    const name = readPluginManifest(dir)?.name ?? basename(dir);
    if ((await loadPluginDir(dir, name)).length > 0) loaded++;
  }
  return loaded;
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
    await p.initialize(DEFAULT_SESSION, {});
    const { registerProviderTools } = await import("@/agents/core/tool-registry.js");
    registerProviderTools(p);
    return true;
  } catch (e: any) {
    log.warn({ name, err: e?.message ?? String(e) }, "provider init/tool registration failed");
    deactivateProvider();
    return false;
  }
}
