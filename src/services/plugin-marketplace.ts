/** Claude-Code-style plugin marketplaces.
 *
 *  A marketplace is any git repo (or local dir) carrying a standard
 *  `.claude-plugin/marketplace.json` manifest at its root. `add` clones it
 *  into ~/.lucky/marketplaces/<id>/; `install <plugin>@<market>` then
 *  resolves an entry to a source string and hands it to plugin-install's
 *  normal install pipeline (stage → adapt → copy → hot-load).
 *
 *  Mirrors plugin-install.ts: same getLuckyDir() root, synchronous fs at
 *  this layer (CLI path, not an HTTP route — not subject to the API async
 *  rules). The registry (marketplaces.json) is write-on-add/remove, so a
 *  write-rename is enough; no hot-reload/self-healing needed. */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { isAbsolute, join, resolve } from "path";
import { getLuckyDir } from "@/config/index.js";
import { z } from "zod";

const MARKETPLACES_DIR = join(getLuckyDir(), "marketplaces");
const REGISTRY_FILE = join(getLuckyDir(), "marketplaces.json");
// Plugin dir is recomputed locally (same as plugin-loader.ts) — keeps this
// module decoupled from plugin-install.ts' module init.
const PLUGINS_DIR = join(getLuckyDir(), "plugins");

/** A marketplace entry's source: a relative subdir within the marketplace
 *  repo (string) or an external git object. Matches the Claude standard. */
export const MarketplacePluginSourceSchema = z.union([
  z.string(),
  z.object({ source: z.string(), ref: z.string().optional(), path: z.string().optional() }),
]);
export type MarketplacePluginSource = z.infer<typeof MarketplacePluginSourceSchema>;

export const MarketplacePluginEntrySchema = z.object({
  name: z.string().min(1),
  source: MarketplacePluginSourceSchema,
  description: z.string().optional(),
  // explicit=true (default) means the plugin ships its own plugin.json;
  // explicit=false describes the plugin purely via this entry.
  explicit: z.boolean().default(true),
  version: z.string().optional(),
  category: z.string().optional(),
  keywords: z.array(z.string()).optional(),
});
export type MarketplacePluginEntry = z.infer<typeof MarketplacePluginEntrySchema>;

export const MarketplaceManifestSchema = z.object({
  name: z.string().min(1),
  owner: z.object({ name: z.string(), url: z.string().optional() }).optional(),
  plugins: z.array(MarketplacePluginEntrySchema),
});
export type MarketplaceManifest = z.infer<typeof MarketplaceManifestSchema>;

export interface MarketplaceRegistryEntry {
  id: string;
  name: string;
  source: string;
  addedAt: number;
  path: string;
}

export interface MarketplaceInfo extends MarketplaceRegistryEntry {
  pluginCount: number;
}

export interface MarketplaceResult {
  ok: boolean;
  id?: string;
  name?: string;
  plugins?: number;
  error?: string;
}

/** Parse + validate a marketplace manifest rooted at `rootDir` — either a
 *  staging tmp dir during add, or marketplaces/<id> once added. Throws a
 *  clear error so callers (getMarketplace / resolve) surface actionable text. */
function readManifest(rootDir: string): MarketplaceManifest {
  const file = join(rootDir, ".claude-plugin", "marketplace.json");
  if (!existsSync(file)) throw new Error(`no .claude-plugin/marketplace.json in ${rootDir}`);
  try {
    return MarketplaceManifestSchema.parse(JSON.parse(readFileSync(file, "utf-8")));
  } catch (e: any) {
    throw new Error(`invalid marketplace.json in ${rootDir}: ${e?.message ?? e}`);
  }
}

function readRegistry(): Record<string, MarketplaceRegistryEntry> {
  if (!existsSync(REGISTRY_FILE)) return {};
  try { return JSON.parse(readFileSync(REGISTRY_FILE, "utf-8")); } catch { return {}; }
}

function writeRegistry(reg: Record<string, MarketplaceRegistryEntry>): void {
  const tmp = REGISTRY_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(reg, null, 2));
  renameSync(tmp, REGISTRY_FILE);
}

/** Fetch + clone a marketplace repo into ~/.lucky/marketplaces/<id>/. The id
 *  is the manifest name lowercased; a duplicate id is refused (remove first
 *  to refresh). */
export async function addMarketplace(source: string): Promise<MarketplaceResult> {
  if (!existsSync(MARKETPLACES_DIR)) mkdirSync(MARKETPLACES_DIR, { recursive: true });
  const { fetchSource } = await import("./plugin-sources.js");
  let fetched;
  try {
    fetched = await fetchSource(source);
  } catch (e: any) {
    return { ok: false, error: `fetch failed: ${e?.message ?? e}` };
  }
  try {
    const staging = fetched.stagingDir;
    if (!existsSync(join(staging, ".claude-plugin", "marketplace.json"))) {
      return { ok: false, error: "not a Claude Code marketplace — missing .claude-plugin/marketplace.json at repo root" };
    }
    let manifest: MarketplaceManifest;
    try {
      manifest = readManifest(staging);
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
    const id = manifest.name.toLowerCase();
    if (readRegistry()[id]) return { ok: false, error: `marketplace "${id}" already added — remove first` };
    const dest = join(MARKETPLACES_DIR, id);
    const { cp } = await import("fs/promises");
    await cp(staging, dest, { recursive: true });
    const reg = readRegistry();
    reg[id] = { id, name: manifest.name, source, addedAt: Date.now(), path: dest };
    writeRegistry(reg);
    return { ok: true, id, name: manifest.name, plugins: manifest.plugins.length };
  } finally {
    await fetched.cleanup().catch(() => {});
  }
}

/** Remove a marketplace's cloned dir and registry entry. */
export function removeMarketplace(id: string): { ok: boolean; error?: string } {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  if (!reg[lid]) return { ok: false, error: `marketplace "${id}" not added` };
  try { rmSync(reg[lid].path, { recursive: true, force: true }); } catch {}
  delete reg[lid];
  writeRegistry(reg);
  return { ok: true };
}

export function listMarketplaces(): MarketplaceInfo[] {
  const reg = readRegistry();
  return Object.values(reg).map((e) => {
    let pluginCount = 0;
    try { pluginCount = readManifest(e.path).plugins.length; } catch {}
    return { ...e, pluginCount };
  });
}

export function getMarketplace(id: string): { manifest: MarketplaceManifest; path: string } {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  if (!reg[lid]) throw new Error(`marketplace "${id}" not added`);
  return { manifest: readManifest(reg[lid].path), path: reg[lid].path };
}

/** Resolve `<pluginName>@<id>` to a source string for plugin-install's
 *  fetchSource. A relative subdir becomes an absolute path (fetchLocal);
 *  an external git object becomes a `github:`/URL string (fetchGit). Throws
 *  on a missing marketplace, missing entry, or an unsupported git `path`. */
export function resolveMarketplacePlugin(id: string, pluginName: string): { fetchSource: string } {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  if (!reg[lid]) throw new Error(`marketplace "${id}" not added`);
  const plugin = readManifest(reg[lid].path).plugins.find((p) => p.name === pluginName);
  if (!plugin) throw new Error(`plugin "${pluginName}" not in marketplace "${id}"`);
  const src = plugin.source;
  if (typeof src === "string") {
    // Relative subdir within the marketplace repo → absolute path; the
    // mainstream case. resolve() also handles an already-absolute source.
    return { fetchSource: isAbsolute(src) ? src : resolve(reg[lid].path, src) };
  }
  if (src.path) {
    // External git source with a subpath would need a clone-then-chdir the
    // git fetcher doesn't do; surface it rather than silently mis-installing.
    throw new Error(`external git source with "path" is not supported yet; use a relative subdir source within the marketplace`);
  }
  const s = src.source;
  if (s.startsWith("github:") || /^https?:\/\//.test(s)) return { fetchSource: s };
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return { fetchSource: `github:${s}` }; // bare user/repo
  return { fetchSource: s };
}

/** Stamp marketplace provenance onto a plugin's install sidecar. Called by
 *  install() after a `name@market` resolution so uninstall/list can trace a
 *  plugin back to its marketplace + entry. Additive — old readers ignore the
 *  two extra keys. */
export function writeMarketplaceProvenance(pluginDirName: string, marketId: string, pluginEntryName: string): void {
  const file = join(PLUGINS_DIR, pluginDirName, ".plugin-source.json");
  try {
    const cur = JSON.parse(readFileSync(file, "utf-8"));
    writeFileSync(file, JSON.stringify({ ...cur, marketplace: marketId, marketplacePlugin: pluginEntryName }, null, 2));
  } catch {}
}
