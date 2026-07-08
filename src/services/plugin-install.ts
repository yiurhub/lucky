/** Plugin lifecycle: install / uninstall / list.
 *
 *  install(source) runs source-resolve → stage → validate → place-into-plugins-dir,
 *  then hot-loads the new plugin so a long-running process picks it up without
 *  restart. Plugins are SELF-CONTAINED — lucky runs NO package manager (no
 *  npm/pnpm/yarn); authors bundle or vendor their deps, and an unbundled plugin
 *  whose entry imports bare specifiers throws ERR_MODULE_NOT_FOUND at load
 *  time, by design. uninstall(name) removes the plugin dir and unregisters
 *  every capability it contributed. list() scans the plugin dir and reports
 *  each plugin's manifest.
 *
 *  Dev mode: when `source` resolves to an existing local dir, install
 *  symlinks it into the plugins dir instead of fetching+copying. Edits to
 *  the source land in the running process on next restart — no reinstall.
 *  The sidecar records `devMode: true` so uninstall / list treat the link
 *  correctly. uninstall(rmSync) removes the symlink, not the target. */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "fs";
import { basename, join, resolve } from "path";
import { getLuckyDir } from "@/config/index.js";
import { readPluginManifest, probeStaticCaps, detectPluginFormat, type PluginManifest, type PluginListEntry, type InstallResult } from "./plugin-types.js";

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
 *  `lucky plugin list`. Dev-mode installs are symlinks, so the dirent's
 *  `isDirectory()` would skip them — use `statSync` which follows links. */
export function list(): PluginListEntry[] {
  if (!existsSync(PLUGINS_DIR)) return [];
  const out: PluginListEntry[] = [];
  for (const entry of readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    const dir = pluginDir(entry.name);
    try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
    const m = readPluginManifest(dir);
    const meta = readSourceMeta(entry.name);
    out.push({
      name: m?.name ?? entry.name,
      version: m?.version ?? "0.0.0",
      format: detectPluginFormat(dir),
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
 *  overwrite an existing plugin; places the source into
 *  ~/.lucky/plugins/<name>/ (symlink for local dev paths, copy for fetched
 *  sources); then hot-loads the plugin so its capabilities register in
 *  the running process. Capabilities are detected at load — no manifest
 *  field declares them. lucky installs NO dependencies — a shipped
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
    return r;
  }

  if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { recursive: true });

  // Dev mode: when `source` resolves to an existing local dir, symlink it
  // into the plugins dir so source edits land in the running process on
  // next restart. Remote sources (git/archive/registry) always go through
  // fetch+copy — there is no "edit the remote" workflow to support.
  const isLocal = existsSync(source) && statSync(source).isDirectory();

  let stagingDir: string;
  let cleanup: (() => Promise<void>) | null = null;
  if (isLocal) {
    stagingDir = resolve(source);
  } else {
    let fetchResult;
    try {
      const { fetchSource } = await import("./plugin-sources.js");
      fetchResult = await fetchSource(source);
    } catch (e: any) {
      return { ok: false, error: `fetch failed: ${e?.message ?? String(e)}` };
    }
    stagingDir = fetchResult.stagingDir;
    cleanup = fetchResult.cleanup;
  }

  try {
    const manifest = readPluginManifest(stagingDir);
    const hasSkillSrc = existsSync(join(stagingDir, "skills")) || existsSync(join(stagingDir, "SKILL.md"));
    const hasCommands = existsSync(join(stagingDir, "commands"));

    // A valid plugin exposes a manifest, a skill source, or a commands dir.
    // If none of those + a plugin.yaml = a pure Hermes Python plugin with
    // no static assets — install it but warn the user that the Python
    // `register(ctx)` code path isn't wired yet (declarative caps only).
    if (!manifest && !hasSkillSrc && !hasCommands) {
      if (existsSync(join(stagingDir, "plugin.yaml"))) {
        return { ok: false, error: "Hermes plugin with no skills/, commands/, or static manifest — nothing to install. Add a SKILL.md or commands/." };
      }
      return { ok: false, error: "no plugin.json / .claude-plugin/plugin.json / SKILL.md / commands/ found in source" };
    }

    const name = manifest?.name ?? basename(stagingDir);
    if (existsSync(pluginDir(name))) {
      return { ok: false, error: `plugin "${name}" already installed — uninstall first` };
    }

    if (isLocal) {
      symlinkSync(stagingDir, pluginDir(name), "dir");
    } else {
      const { cp } = await import("fs/promises");
      await cp(stagingDir, pluginDir(name), { recursive: true });
    }

    // Plugins are self-contained — lucky installs no dependencies. A shipped
    // package.json only signals the author expects deps to resolve; warn so the
    // user knows why a bare-importing entry will fail at load time.
    if (existsSync(join(pluginDir(name), "package.json"))) {
      console.warn(`[plugin] "${name}" ships package.json — lucky installs no deps; the plugin must be self-contained`);
    }

    // Sidecar: original URI + install timestamp (+ devMode flag when symlinked).
    writeFileSync(sourceMetaFile(name), JSON.stringify({
      source,
      installedAt: Date.now(),
      ...(isLocal ? { devMode: true } : {}),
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
    if (cleanup) await cleanup().catch(() => {});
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