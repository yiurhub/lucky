/** Plugin loader — scans ~/.lucky/plugins/<name>/, imports each plugin's
 *  entry, injects a PluginCore handle, then dispatches by `provides`:
 *    - memory-provider → registerProvider(instance)
 *    - tools          → registerPluginTools(getTools?.() ?? default[])
 *    - skill          → no-op (install-time materialisation lands the
 *                        SKILL.md in workspaces/skills/, which skill.ts
 *                        auto-scans at bootstrap).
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
import { PluginManifestSchema, type PluginManifest } from "./plugin-types.js";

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
    const manifest = readManifest(name);
    if (!manifest) continue;

    const entryPath = join(PLUGINS_DIR, name, manifest.entry);
    if (!existsSync(entryPath)) {
      log.warn({ plugin: name, entry: manifest.entry }, "entry not found");
      continue;
    }

    try {
      // Windows ESM quirk: `await import("/abs/path")` fails with
      // ERR_UNSUPPORTED_ESM_URL_SCHEME — wrap as a file:// URL.
      const url = pathToFileURL(entryPath).href;
      const mod: any = await import(url);
      const exported = mod.default ?? mod;
      const instance = typeof exported === "function" ? new exported() : exported;
      if (!instance) { log.warn({ plugin: name }, "no default export"); continue; }

      const core: PluginCore = {
        config: loadConfigSingleton,
        loadConfig,
        writeConfig,
        log: (tag: string) => logger(`plugin:${name}:${tag}`),
        DEFAULT_SESSION,
        injectedAt: Date.now(),
      };
      if (typeof instance.injectCore === "function") instance.injectCore(core);

      for (const cap of manifest.provides) {
        if (cap === "memory-provider") {
          if (!looksLikeMemoryProvider(instance)) { log.warn({ plugin: name }, "provides memory-provider but shape doesn't match"); continue; }
          registerProvider(instance);
          log.info({ plugin: name, capabilities: manifest.capabilities?.memory }, "loaded plugin [memory-provider]");
          loaded++;
        } else if (cap === "tools") {
          const tools: StructuredTool[] = typeof instance.getTools === "function"
            ? await instance.getTools()
            : Array.isArray(instance) ? instance : [];
          if (!tools.length) { log.warn({ plugin: name }, "provides tools but getTools() returned []"); continue; }
          const { registerPluginTools } = await import("@/agents/tools.js");
          registerPluginTools(tools);
          log.info({ plugin: name, count: tools.length }, "loaded plugin [tools]");
          loaded++;
        } else if (cap === "skill") {
          // No-op at load time — SKILL.md was materialised at install
          // time into workspaces/skills/, which skill.ts auto-scans.
          log.info({ plugin: name }, "loaded plugin [skill]");
          loaded++;
        }
      }
    } catch (e: any) {
      log.warn({ plugin: name, err: e?.message ?? String(e) }, "plugin load failed");
    }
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