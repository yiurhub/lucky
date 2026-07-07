/** Plugin lifecycle: install / uninstall / list.
 *
 *  install(source) runs source-resolve → stage → validate →
 *  copy-into-plugins-dir, then hot-loads the new plugin so a long-running
 *  process picks it up without restart. Plugins are SELF-CONTAINED — lucky
 *  runs NO package manager (no npm/pnpm/yarn); authors bundle or vendor
 *  their deps, and an unbundled plugin whose entry imports bare specifiers
 *  throws ERR_MODULE_NOT_FOUND at load time, by design. uninstall(name)
 *  removes the plugin dir and unregisters every capability it contributed.
 *  list() scans the plugin dir and reports each plugin's manifest. */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { basename, join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { readPluginManifest, probeStaticCaps, type PluginManifest, type PluginListEntry, type InstallResult } from "./plugin-types.js";

export type { PluginManifest, PluginListEntry, InstallResult };

export const PLUGINS_DIR = join(getLuckyDir(), "plugins");

function pluginDir(name: string): string { return join(PLUGINS_DIR, name); }
function sourceMetaFile(name: string): string { return join(pluginDir(name), ".plugin-source.json"); }

function readSourceMeta(name: string): { source: string; installedAt: number } {
  try { return JSON.parse(readFileSync(sourceMetaFile(name), "utf-8")); }
  catch { return { source: "local", installedAt: 0 }; }
}

/** Scan the user plugin dir and return one entry per valid manifest.
 *  Cheap enough to call without caching — the CLI calls this once per
 *  `lucky plugin list`. */
export function list(): PluginListEntry[] {
  if (!existsSync(PLUGINS_DIR)) return [];
  const out: PluginListEntry[] = [];
  for (const entry of readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = pluginDir(entry.name);
    const m = readPluginManifest(dir);
    const meta = readSourceMeta(entry.name);
    out.push({
      name: m?.name ?? entry.name,
      version: m?.version ?? "0.0.0",
      provides: probeStaticCaps(dir, m),
      ...(m?.description ? { description: m.description } : {}),
      path: dir,
      source: meta.source,
      installedAt: meta.installedAt,
    });
  }
  return out;
}

/** Install a plugin from a direct source (file/git/archive/registry) or
 *  `<plugin>@<marketplace>` resolved against an added marketplace (see
 *  plugin-marketplace.ts). Accepts a manifest (plugin.json or
 *  .claude-plugin/plugin.json), a SKILL.md, or a commands/ dir; refuses to
 *  overwrite an existing plugin; copies the staging dir into
 *  ~/.lucky/plugins/<name>/; then hot-loads the plugin so its capabilities
 *  register in the running process. Capabilities are detected at load — no
 *  manifest field declares them. lucky installs NO dependencies — a shipped
 *  package.json only earns a self-containment warning. Writes a
 *  `.plugin-source.json` sidecar so uninstall can correlate. */
export async function install(source: string): Promise<InstallResult> {
  // `<plugin>@<marketplace>` resolves against an added marketplace BEFORE the
  // source fetcher runs — otherwise `resolve()` would route a bare `x@y`
  // string to the skills.sh hub. The Claude-Code form is exactly `name@id`
  // (no scheme, slash, or colon) so SSH git URLs like `git@host:path` and
  // anything else containing `@` falls through to the normal fetchers.
  if (/^[\w.-]+@[\w.-]+$/.test(source)) {
    const at = source.lastIndexOf("@");
    const pluginName = source.slice(0, at);
    const marketId = source.slice(at + 1);
    const { resolveMarketplacePlugin } = await import("./plugin-marketplace.js");
    let resolved;
    try {
      resolved = resolveMarketplacePlugin(marketId, pluginName);
    } catch (e: any) {
      return { ok: false, error: `marketplace: ${e?.message ?? e}` };
    }
    const r = await install(resolved.fetchSource);
    if (r.ok && r.plugin) {
      // Stamp marketplace provenance onto the sidecar after the recursive
      // install wrote its own {source, installedAt}.
      try {
        const { writeMarketplaceProvenance } = await import("./plugin-marketplace.js");
        writeMarketplaceProvenance(r.plugin.name, marketId, pluginName);
      } catch {}
    }
    return r;
  }

  if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { recursive: true });

  let fetchResult;
  try {
    const { fetchSource } = await import("./plugin-sources.js");
    fetchResult = await fetchSource(source);
  } catch (e: any) {
    return { ok: false, error: `fetch failed: ${e?.message ?? String(e)}` };
  }

  try {
    const stagingDir = fetchResult.stagingDir;
    const manifest = readPluginManifest(stagingDir);
    const hasSkillSrc = existsSync(join(stagingDir, "skills")) || existsSync(join(stagingDir, "SKILL.md"));
    const hasCommands = existsSync(join(stagingDir, "commands"));

    // A valid plugin exposes a manifest, a skill source, or a commands dir.
    // None of those + a plugin.yaml = a Hermes/Python plugin the loader can't
    // run (Node ≠ Python) — point the user at MCP instead of installing an
    // empty shell.
    if (!manifest && !hasSkillSrc && !hasCommands) {
      if (existsSync(join(stagingDir, "plugin.yaml"))) {
        return { ok: false, error: "Hermes/Python plugin not supported — wrap its tools as an MCP server or a native lucky plugin (docs/plugin-porting.md)" };
      }
      return { ok: false, error: "no plugin.json / .claude-plugin/plugin.json / SKILL.md / commands/ found in source" };
    }

    const name = manifest?.name ?? basename(stagingDir);
    if (existsSync(pluginDir(name))) {
      return { ok: false, error: `plugin "${name}" already installed — uninstall first` };
    }

    const { cp } = await import("fs/promises");
    await cp(stagingDir, pluginDir(name), { recursive: true });

    // Plugins are self-contained — lucky installs no dependencies. A shipped
    // package.json only signals the author expects deps to resolve; warn so the
    // user knows why a bare-importing entry will fail at load time.
    if (existsSync(join(pluginDir(name), "package.json"))) {
      console.warn(`[plugin] "${name}" ships package.json — lucky installs no deps; the plugin must be self-contained`);
    }

    // Sidecar: original URI + install timestamp.
    writeFileSync(sourceMetaFile(name), JSON.stringify({
      source,
      installedAt: Date.now(),
    }, null, 2));

    // Hot-load into the running process so a long-lived server/TUI picks the
    // plugin up without restart. A one-shot CLI exits right after, so this is
    // a no-op there; a hot-load failure never undoes the install — the files
    // are on disk and the next boot's loadPlugins() picks them up. loadPlugin
    // returns the caps it actually registered, which is the precise `provides`.
    let caps: string[] = [];
    try {
      const { loadPlugin } = await import("./plugin-loader.js");
      caps = await loadPlugin(name);
    } catch (e: any) {
      console.warn(`[plugin] hot-load failed for "${name}" (will load on next restart): ${e?.message ?? e}`);
    }

    return {
      ok: true,
      plugin: {
        name,
        version: manifest?.version ?? "0.0.0",
        provides: caps.length ? caps : probeStaticCaps(pluginDir(name), manifest),
        ...(manifest?.description ? { description: manifest.description } : {}),
        path: pluginDir(name),
        source,
        installedAt: Date.now(),
      },
    };
  } finally {
    await fetchResult.cleanup().catch(() => {});
  }
}

/** Uninstall a plugin by name. Removes the plugin dir and unregisters every
 *  capability (skill root, commands, MCP servers) the plugin contributed. */
export async function uninstall(name: string): Promise<InstallResult> {
  const dir = pluginDir(name);
  if (!existsSync(dir)) return { ok: false, error: `plugin "${name}" not installed` };
  try {
    rmSync(dir, { recursive: true, force: true });
    // The plugin's skills/commands were registered from its dir at load
    // time — drop them so they vanish from the live indices.
    try { (await import("@/services/skill.js")).unregisterSkillRoot(`plugin:${name}`); } catch {}
    try { (await import("@/services/commands.js")).unregisterPluginCommands(name); } catch {}
    try { (await import("@/services/mcp-client.js")).unregisterPluginMcpServers(name); } catch {}
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: `uninstall failed: ${e?.message ?? String(e)}` };
  }
}