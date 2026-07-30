/** Plugin lifecycle: install / uninstall / update / list / enable / disable /
 *  validate.
 *
 *  install(source) runs source-resolve → stage → validate → place-into-plugins-dir,
 *  then hot-loads the new plugin so a long-running process picks it up without
 *  restart. Plugins are SELF-CONTAINED — lucky runs NO package manager (no
 *  npm/pnpm/yarn); authors bundle or vendor their deps, and an unbundled plugin
 *  whose entry imports bare specifiers throws ERR_MODULE_NOT_FOUND at load
 *  time, by design. The install also flips `enabledPlugins[name] = true`
 *  (settings-first, like CC) so the loader's enable-gate admits it.
 *
 *  update(name) re-fetches the recorded source, validates, and atomically
 *  replaces the plugin dir (caps unregistered then re-loaded); the per-plugin
 *  data dir is untouched. uninstall(name) removes the dir, the enabled flag,
 *  and every capability it contributed (data dir kept unless removal is forced).
 *  list() scans the plugin dir and reports each plugin's manifest + enabled
 *  state.
 *
 *  Dev mode: when `source` resolves to an existing local dir, install
 *  symlinks it into the plugins dir instead of fetching+copying. Edits to
 *  the source land in the running process on next restart — no reinstall.
 *  The sidecar records `devMode: true` so uninstall / list treat the link
 *  correctly. uninstall(rmSync) removes the symlink, not the target. */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "fs";
import { basename, join, resolve, sep } from "path";
import { getLuckyDir, loadConfig, writeConfig, reloadConfig } from "@/config/index.js";
import { readPluginManifest, probeStaticCaps, detectPluginFormat, type PluginManifest, type PluginListEntry, type InstallResult } from "./types.js";
import { findBuiltinPluginDirs, BUILTIN_PLUGINS_DIR } from "./loader.js";
import { listMemoryProviders } from "../providers/memory/provider.js";

export type { PluginManifest, PluginListEntry, InstallResult };

export const PLUGINS_DIR = join(getLuckyDir(), "plugins");
/** Per-plugin persistent data (~/.lucky/plugins-data/<name>/). Survives
 *  `update`; removed on uninstall unless forced. */
export const PLUGINS_DATA_DIR = join(getLuckyDir(), "plugins-data");

function pluginDir(name: string): string { return join(PLUGINS_DIR, name); }
function dataDirFor(name: string): string { return join(PLUGINS_DATA_DIR, name); }
function sourceMetaFile(name: string): string { return join(pluginDir(name), ".plugin-source.json"); }

interface SourceMeta { source: string; installedAt: number; devMode?: boolean; installedVersion?: string }

function readSourceMeta(name: string): SourceMeta {
  try { return JSON.parse(readFileSync(sourceMetaFile(name), "utf-8")); }
  catch { return { source: "local", installedAt: 0 }; }
}

/** Resolve a plugin's version the CC way: manifest.version → recorded
 *  installedVersion → "0.0.0". (git sha capture is a future refinement;
 *  manifest.version is authoritative for self-contained plugins.) */
function versionOf(dir: string, manifest: PluginManifest | null, recorded?: string): string {
  if (manifest?.version) return manifest.version;
  if (recorded) return recorded;
  return "0.0.0";
}

/** Read the enabled flag for a plugin name. Absent or `true` ⇒ enabled
 *  (so already-installed plugins keep loading); explicit `false` ⇒ disabled. */
function isEnabled(name: string): boolean {
  const cfg = loadConfig();
  return cfg.plugins?.enabledPlugins?.[name] !== false;
}

/** Write `enabledPlugins[name] = value` (or delete on undefined) and refresh
 *  the config singleton. */
function setEnabledFlag(name: string, value: boolean | undefined): void {
  const cfg = loadConfig();
  const enabledPlugins = { ...(cfg.plugins?.enabledPlugins ?? {}) };
  if (value === undefined) delete enabledPlugins[name];
  else enabledPlugins[name] = value;
  writeConfig({ ...cfg, plugins: { ...(cfg.plugins ?? { enabledPlugins: {}, extraKnownMarketplaces: {}, pluginConfigs: {} }), enabledPlugins } });
  reloadConfig();
}

/** Scan the user plugin dir and return one entry per valid manifest, then
 *  append builtins shipped under src/plugins/. Cheap enough to call without
 *  caching — the CLI calls this once per `lucky plugin list`. Dev-mode
 *  installs are symlinks, so the dirent's `isDirectory()` would skip them —
 *  use `statSync` which follows links. On a name collision the user plugin
 *  wins (override semantics — a reinstalled user copy shadows the builtin). */
export function list(): PluginListEntry[] {
  const userPlugins: PluginListEntry[] = [];
  if (existsSync(PLUGINS_DIR)) {
    for (const entry of readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
      const dir = pluginDir(entry.name);
      try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
      const m = readPluginManifest(dir);
      const meta = readSourceMeta(entry.name);
      userPlugins.push({
        name: m?.name ?? entry.name,
        version: versionOf(dir, m, meta.installedVersion),
        format: detectPluginFormat(dir),
        provides: probeStaticCaps(dir, m),
        enabled: isEnabled(entry.name),
        ...(m?.description ? { description: m.description } : {}),
        path: dir,
        source: meta.source,
        installedAt: meta.installedAt,
      });
    }
  }
  const seen = new Set(userPlugins.map((p) => p.name));
  return [...userPlugins, ...listBuiltins().filter((b) => !seen.has(b.name))];
}

/** Builtins are always-on, ship under src/plugins/ (not ~/.lucky/plugins/),
 *  and carry no install source. Surfaced here so the list view, TUI picker,
 *  and settings UI can show them — without this they are invisible even when
 *  active. The code-cap (memory-provider) is inferred from the registry rather
 *  than by importing the entry, so listing stays cheap and side-effect-free. */
export function listBuiltins(): PluginListEntry[] {
  let dirs: string[];
  try { dirs = findBuiltinPluginDirs(BUILTIN_PLUGINS_DIR); }
  catch { return []; }
  let providers: string[];
  try { providers = listMemoryProviders(); } catch { providers = []; }
  const out: PluginListEntry[] = [];
  for (const dir of dirs) {
    const m = readPluginManifest(dir);
    const name = m?.name ?? basename(dir);
    const provides = probeStaticCaps(dir, m);
    if (m?.entry && providers.includes(name)) provides.push("memory-provider");
    out.push({
      name,
      version: versionOf(dir, m),
      format: detectPluginFormat(dir),
      provides,
      enabled: true,
      builtin: true,
      ...(m?.description ? { description: m.description } : {}),
      path: dir,
      source: "builtin",
      installedAt: 0,
    });
  }
  return out;
}

/** True for a plugin name that ships under src/plugins/. Builtins are never
 *  uninstallable or disablable — the lifecycle verbs use this as a guard. */
export function isBuiltin(name: string): boolean {
  return listBuiltins().some((b) => b.name === name);
}

/** Stage → validate → place a plugin dir, shared by install + update. Writes
 *  the sidecar (source + installedVersion + devMode) and ensures the data dir.
 *  Returns the plugin name on success. */
async function placePlugin(stagingDir: string, source: string, isLocal: boolean): Promise<{ name: string; manifest: PluginManifest | null; version: string }> {
  const manifest = readPluginManifest(stagingDir);
  const hasSkillSrc = existsSync(join(stagingDir, "skills")) || existsSync(join(stagingDir, "SKILL.md"));
  const hasCommands = existsSync(join(stagingDir, "commands"));
  const hasAgents = existsSync(join(stagingDir, "agents"));
  const hasHooks = existsSync(join(stagingDir, "hooks")) || existsSync(join(stagingDir, "hooks.json"));

  if (!manifest && !hasSkillSrc && !hasCommands && !hasAgents && !hasHooks) {
    if (existsSync(join(stagingDir, "plugin.yaml"))) {
      throw new Error("Hermes plugin with no skills/, commands/, agents/, hooks/, or static manifest — nothing to install. Add a SKILL.md or commands/.");
    }
    throw new Error("no .claude-plugin/plugin.json / plugin.json / SKILL.md / commands/ / agents/ / hooks/ found in source");
  }

  const name = manifest?.name ?? basename(stagingDir);
  if (!/^[a-z0-9][-a-z0-9._]*$/i.test(name)) {
    throw new Error(`invalid plugin name "${name}" — must match the Claude-Code id rule (leading alphanumeric, then alnum/hyphen/dot/underscore)`);
  }

  // Dev-symlink only for sources the user keeps OUTSIDE ~/.lucky (a real dev
  // checkout they edit). A marketplace clone resolves to a path INSIDE
  // ~/.lucky/marketplaces and must be copied: symlinking it would couple
  // uninstall to the marketplace's tree and needs privileges Windows does
  // not grant without developer mode (EPERM).
  const symlinkDev = isLocal && !resolve(stagingDir).startsWith(getLuckyDir() + sep);
  if (symlinkDev) {
    try { symlinkSync(stagingDir, pluginDir(name), "dir"); } catch (e: any) { if (!/already exists/i.test(e?.message)) throw e; }
  } else {
    const { cp } = await import("fs/promises");
    await cp(stagingDir, pluginDir(name), { recursive: true });
  }

  if (existsSync(join(pluginDir(name), "package.json"))) {
    console.warn(`[plugin] "${name}" ships package.json — lucky installs no deps; the plugin must be self-contained`);
  }

  const version = versionOf(stagingDir, manifest);
  writeFileSync(sourceMetaFile(name), JSON.stringify({
    source,
    installedAt: Date.now(),
    installedVersion: version,
    ...(symlinkDev ? { devMode: true } : {}),
  }, null, 2));

  if (!existsSync(dataDirFor(name))) mkdirSync(dataDirFor(name), { recursive: true });

  return { name, manifest, version };
}

/** Install a plugin from a direct source (file/git/archive/registry) or
 *  `<plugin>@<marketplace>` resolved against an added marketplace (see
 *  plugin-marketplace.ts). Accepts a manifest (.claude-plugin/plugin.json or
 *  plugin.json), a SKILL.md, commands/, agents/, or hooks/; refuses to
 *  overwrite an existing plugin; settings-first enables it; then hot-loads. */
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
    const { resolveMarketplacePlugin } = await import("./marketplace.js");
    let resolved;
    try {
      resolved = resolveMarketplacePlugin(marketId, pluginName);
    } catch (e: any) {
      return { ok: false, error: `marketplace: ${e?.message ?? e}` };
    }
    return install(resolved.fetchSource);
  }

  if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { recursive: true });

  const isLocal = existsSync(source) && statSync(source).isDirectory();

  let stagingDir: string;
  let cleanup: (() => Promise<void>) | null = null;
  if (isLocal) {
    stagingDir = resolve(source);
  } else {
    let fetchResult;
    try {
      const { fetchSource } = await import("./sources.js");
      fetchResult = await fetchSource(source);
    } catch (e: any) {
      return { ok: false, error: `fetch failed: ${e?.message ?? String(e)}` };
    }
    stagingDir = fetchResult.stagingDir;
    cleanup = fetchResult.cleanup;
  }

  try {
    // Pre-check name collision before placing files (placePlugin copies first).
    const probeManifest = readPluginManifest(stagingDir);
    const probeName = probeManifest?.name ?? basename(stagingDir);
    if (existsSync(pluginDir(probeName))) {
      return { ok: false, error: `plugin "${probeName}" already installed — uninstall or update first` };
    }

    const { name, manifest, version } = await placePlugin(stagingDir, source, isLocal);
    setEnabledFlag(name, true); // settings-first: admit through the loader gate

    let caps: string[] = [];
    try {
      const { loadPlugin } = await import("./loader.js");
      caps = await loadPlugin(name);
    } catch (e: any) {
      console.warn(`[plugin] hot-load failed for "${name}" (will load on next restart): ${e?.message ?? e}`);
    }

    return {
      ok: true,
      plugin: {
        name,
        version,
        provides: caps.length ? caps : probeStaticCaps(pluginDir(name), manifest),
        ...(manifest?.description ? { description: manifest.description } : {}),
        path: pluginDir(name),
        source,
        installedAt: Date.now(),
        enabled: true,
      },
    };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  } finally {
    if (cleanup) await cleanup().catch(() => {});
  }
}

/** Re-fetch the recorded source and atomically replace the plugin dir. Caps
 *  are unregistered from the old copy then re-loaded from the new; the
 *  per-plugin data dir is preserved. No-op (with a hint) when the version is
 *  unchanged. */
export async function update(name: string): Promise<InstallResult> {
  if (isBuiltin(name)) return { ok: false, error: `"${name}" is a built-in plugin and cannot be updated` };
  const dir = pluginDir(name);
  if (!existsSync(dir)) return { ok: false, error: `plugin "${name}" not installed` };
  const meta = readSourceMeta(name);
  if (meta.devMode) return { ok: false, error: `"${name}" is a dev-mode symlink — edit the source and restart` };
  if (!meta.source || meta.source === "local") return { ok: false, error: `"${name}" has no fetchable source recorded` };

  const { fetchSource } = await import("./sources.js");
  let fetched;
  try { fetched = await fetchSource(meta.source); }
  catch (e: any) { return { ok: false, error: `fetch failed: ${e?.message ?? e}` }; }

  try {
    const newManifest = readPluginManifest(fetched.stagingDir);
    const newVersion = versionOf(fetched.stagingDir, newManifest);
    if (newVersion === meta.installedVersion && newVersion !== "0.0.0") {
      return { ok: false, error: `already at ${newVersion} — nothing to update` };
    }
    // Unregister caps from the old copy before replacing the dir.
    await unloadCaps(name);
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
    const { cp } = await import("fs/promises");
    await cp(fetched.stagingDir, dir, { recursive: true });
    writeFileSync(sourceMetaFile(name), JSON.stringify({
      source: meta.source,
      installedAt: meta.installedAt,
      installedVersion: newVersion,
      updatedAt: Date.now(),
    }, null, 2));

    let caps: string[] = [];
    try { caps = await (await import("./loader.js")).loadPlugin(name); }
    catch (e: any) { console.warn(`[plugin] re-load failed for "${name}": ${e?.message ?? e}`); }

    return {
      ok: true,
      plugin: {
        name, version: newVersion,
        provides: caps.length ? caps : probeStaticCaps(dir, newManifest),
        path: dir, source: meta.source, installedAt: meta.installedAt, enabled: isEnabled(name),
      },
    };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  } finally {
    await fetched.cleanup().catch(() => {});
  }
}

/** Unregister every declarative cap a plugin contributed (skill / commands /
 *  mcp / agents / hooks). Code-cap tools have no per-plugin unregister yet —
 *  they persist until restart. Used by update + disable + uninstall. */
async function unloadCaps(name: string): Promise<void> {
  try { (await import("@/services/skills/skill.js")).unregisterSkillRoot(`plugin:${name}`); } catch {}
  try { (await import("@/services/plugins/commands.js")).unregisterPluginCommands(name); } catch {}
  try { (await import("@/services/mcp/index.js")).unregisterPluginMcpServers(name); } catch {}
  try { (await import("@/services/plugins/hooks.js")).unregisterPluginHooks(name); } catch {}
  try { (await import("@/services/plugins/agents.js")).unregisterPluginAgents(name); } catch {}
}

/** Enable a previously-installed (or disabled) plugin and hot-load it. */
export async function enable(name: string): Promise<InstallResult> {
  if (!existsSync(pluginDir(name))) return { ok: false, error: `plugin "${name}" not installed` };
  setEnabledFlag(name, true);
  let caps: string[] = [];
  try { caps = await (await import("./loader.js")).loadPlugin(name); }
  catch (e: any) { return { ok: false, error: `load failed: ${e?.message ?? e}` }; }
  return { ok: true, plugin: { name, version: versionOf(pluginDir(name), readPluginManifest(pluginDir(name))), provides: caps, path: pluginDir(name), source: readSourceMeta(name).source, installedAt: readSourceMeta(name).installedAt, enabled: true } };
}

/** Disable a plugin (keep files, stop loading). Declarative caps are
 *  unregistered live; code-cap tools need a restart to fully vanish. */
export async function disable(name: string): Promise<InstallResult> {
  if (isBuiltin(name)) return { ok: false, error: `"${name}" is a built-in plugin and cannot be disabled` };
  if (!existsSync(pluginDir(name))) return { ok: false, error: `plugin "${name}" not installed` };
  setEnabledFlag(name, false);
  await unloadCaps(name);
  return { ok: true };
}

/** Validate a plugin dir without installing: manifest parse, format, static
 *  caps. Returns errors (blocking) + warnings. The CC `plugin validate` verb. */
export function validate(dir: string): { ok: boolean; errors: string[]; warnings: string[]; provides: string[]; format?: string } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!existsSync(dir)) return { ok: false, errors: [`not found: ${dir}`], warnings, provides: [] };
  const format = detectPluginFormat(dir);
  if (format === "python") errors.push("Python plugins are not supported — wrap as an MCP server via `lucky mcp add`");
  const manifest = readPluginManifest(dir);
  if (!manifest && format === "claude-code") errors.push("manifest present but failed to parse");
  if (manifest?.entry && !existsSync(join(dir, manifest.entry))) warnings.push(`declared entry "${manifest.entry}" not found`);
  const provides = probeStaticCaps(dir, manifest);
  if (!manifest && provides.length === 0) errors.push("no manifest and no detectable capability (SKILL.md / commands/ / agents/ / hooks/)");
  if (existsSync(join(dir, "package.json"))) warnings.push("ships package.json — lucky installs no deps; plugin must be self-contained");
  return { ok: errors.length === 0, errors, warnings, provides, format };
}

/** Uninstall a plugin by name. Removes the plugin dir, the enabled flag, the
 *  data dir (unless keepData), and unregisters every capability. */
export async function uninstall(name: string, opts: { keepData?: boolean } = {}): Promise<InstallResult> {
  if (isBuiltin(name)) return { ok: false, error: `"${name}" is a built-in plugin and cannot be uninstalled` };
  const dir = pluginDir(name);
  if (!existsSync(dir)) return { ok: false, error: `plugin "${name}" not installed` };
  try {
    await unloadCaps(name);
    rmSync(dir, { recursive: true, force: true });
    setEnabledFlag(name, undefined);
    if (!opts.keepData && existsSync(dataDirFor(name))) {
      try { rmSync(dataDirFor(name), { recursive: true, force: true }); } catch {}
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: `uninstall failed: ${e?.message ?? String(e)}` };
  }
}
