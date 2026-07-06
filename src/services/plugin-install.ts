/** Plugin lifecycle: install / uninstall / list.
 *
 *  install(source) runs the full SourceResolver → staging → validate →
 *  copy → npm-install → skill-materialise pipeline. uninstall(name)
 *  removes the plugin dir and any materialised skill. list() scans the
 *  plugin dir and reports each plugin's manifest. */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { basename, join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { PluginManifestSchema, type PluginManifest, type PluginListEntry, type InstallResult } from "./plugin-types.js";

export { PluginManifestSchema };
export type { PluginManifest, PluginListEntry, InstallResult };

const PLUGINS_DIR = join(getLuckyDir(), "plugins");
const SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");

function pluginDir(name: string): string { return join(PLUGINS_DIR, name); }
function sourceMetaFile(name: string): string { return join(pluginDir(name), ".plugin-source.json"); }
function skillSidecarFile(skillDir: string): string { return join(skillDir, ".skill-source.json"); }

function readManifest(name: string): PluginManifest | null {
  const dir = pluginDir(name);
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
    return PluginManifestSchema.parse(raw);
  } catch {
    return null;
  }
}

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
    const m = readManifest(entry.name);
    if (!m) continue;
    const meta = readSourceMeta(entry.name);
    out.push({
      name: m.name,
      version: m.version,
      provides: m.provides,
      ...(m.description ? { description: m.description } : {}),
      path: pluginDir(entry.name),
      source: meta.source,
      installedAt: meta.installedAt,
    });
  }
  return out;
}

/** Spawn `npm install --production` in `cwd`. Windows uses `cmd /d /s /c npm.cmd`
 *  (npm.cmd is a batch file — Node 20's bare `spawn("npm.cmd", …)` returns EINVAL
 *  on Windows). Unix uses `npm` directly. 180s timeout. */
async function npmInstall(cwd: string): Promise<void> {
  const { spawn } = await import("child_process");
  const isWin = process.platform === "win32";
  return new Promise<void>((resolve, reject) => {
    const proc = isWin
      ? spawn("cmd", ["/d", "/s", "/c", "npm.cmd install --production --no-audit --no-fund"], { cwd, stdio: "ignore" })
      : spawn("npm", ["install", "--production", "--no-audit", "--no-fund"], { cwd, stdio: "ignore" });
    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      reject(new Error("npm install timed out after 180s"));
    }, 180_000);
    proc.on("error", (e) => { clearTimeout(timer); reject(e); });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`npm install exited ${code}`));
    });
  });
}

/** Move SKILL.md from a plugin into the workspaces/skills dir as
 *  `plugin-<name>/`, with a sidecar marking its plugin origin so
 *  uninstall can find it back. */
function materialiseSkill(pluginName: string, sourceSkillPath: string): void {
  const targetDir = join(SKILLS_DIR, `plugin-${pluginName}`);
  mkdirSync(targetDir, { recursive: true });
  const content = readFileSync(sourceSkillPath, "utf-8");
  writeFileSync(join(targetDir, "SKILL.md"), content);
  writeFileSync(skillSidecarFile(targetDir), JSON.stringify({
    source: `plugin:${pluginName}`,
    installedAt: Date.now(),
  }, null, 2));
}

/** Install a plugin from any supported source URI. Validates the
 *  manifest (or upgrades to "skill-only" when only SKILL.md is present),
 *  refuses to overwrite an existing plugin, copies the staging dir into
 *  ~/.lucky/plugins/<name>/, runs `npm install --production` if a
 *  package.json is present, and materialises SKILL.md for skill
 *  plugins. Writes a `.plugin-source.json` sidecar so uninstall can
 *  correlate. */
export async function install(source: string): Promise<InstallResult> {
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
    const manifestPath = join(stagingDir, "plugin.json");
    const skillPath = join(stagingDir, "SKILL.md");

    // Ecosystem adapters run first — they translate non-canonical formats
    // (Claude Code, Hermes) into a synthetic plugin.json. Order doesn't
    // matter since each detects via its own marker file.
    const { isClaudePlugin, adaptClaudePlugin, isHermesPlugin, adaptHermesPlugin } = await import("./plugin-adapter.js");
    if (isClaudePlugin(stagingDir)) {
      const adapted = adaptClaudePlugin(stagingDir);
      for (const w of adapted.warnings) console.warn(`[plugin-adapter] ${w}`);
      writeFileSync(manifestPath, JSON.stringify(adapted.syntheticManifest, null, 2));
    } else if (isHermesPlugin(stagingDir)) {
      const adapted = adaptHermesPlugin(stagingDir);
      for (const w of adapted.warnings) console.warn(`[plugin-adapter] ${w}`);
      writeFileSync(manifestPath, JSON.stringify(adapted.syntheticManifest, null, 2));
    }

    let manifest: PluginManifest;
    if (existsSync(manifestPath)) {
      try {
        const raw = JSON.parse(readFileSync(manifestPath, "utf-8"));
        manifest = PluginManifestSchema.parse(raw);
      } catch (e: any) {
        return { ok: false, error: `invalid plugin.json: ${e?.message ?? String(e)}` };
      }
    } else if (existsSync(skillPath)) {
      // Pure-skill plugin — synthesise a manifest.
      manifest = { name: basename(stagingDir), version: "0.0.1", entry: "SKILL.md", provides: ["skill"] };
    } else {
      return { ok: false, error: "no plugin.json or SKILL.md found in source" };
    }

    if (existsSync(pluginDir(manifest.name))) {
      return { ok: false, error: `plugin "${manifest.name}" already installed — uninstall first` };
    }

    // Move staging → plugin dir. Use rmSync + recursive copy via fs.
    const { cp } = await import("fs/promises");
    await cp(stagingDir, pluginDir(manifest.name), { recursive: true });

    // npm install when a package.json ships with the plugin.
    if (existsSync(join(pluginDir(manifest.name), "package.json"))) {
      try {
        await npmInstall(pluginDir(manifest.name));
      } catch (e: any) {
        return { ok: false, error: `npm install failed: ${e?.message ?? String(e)} (files preserved at ${pluginDir(manifest.name)}; retry manually)` };
      }
    }

    // Materialise SKILL.md if the plugin provides "skill".
    if (manifest.provides.includes("skill") && existsSync(skillPath)) {
      materialiseSkill(manifest.name, skillPath);
    }

    // Sidecar: original URI + install timestamp.
    writeFileSync(sourceMetaFile(manifest.name), JSON.stringify({
      source,
      installedAt: Date.now(),
    }, null, 2));

    return {
      ok: true,
      plugin: {
        name: manifest.name,
        version: manifest.version,
        provides: manifest.provides,
        ...(manifest.description ? { description: manifest.description } : {}),
        path: pluginDir(manifest.name),
        source,
        installedAt: Date.now(),
      },
    };
  } finally {
    await fetchResult.cleanup().catch(() => {});
  }
}

/** Uninstall a plugin by name. Removes the plugin dir and any
 *  materialised `plugin-<name>` skill. */
export async function uninstall(name: string): Promise<InstallResult> {
  const dir = pluginDir(name);
  if (!existsSync(dir)) return { ok: false, error: `plugin "${name}" not installed` };
  try {
    rmSync(dir, { recursive: true, force: true });
    const skillDir = join(SKILLS_DIR, `plugin-${name}`);
    if (existsSync(skillDir)) rmSync(skillDir, { recursive: true, force: true });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: `uninstall failed: ${e?.message ?? String(e)}` };
  }
}