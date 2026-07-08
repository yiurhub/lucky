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

interface MarketplaceEntry {
  name: string;
  source: string | { source: string; ref?: string; path?: string };
  description?: string;
  explicit?: boolean;
  version?: string;
  category?: string;
  keywords?: string[];
}
interface MarketplaceManifest {
  name: string;
  owner?: { name: string; url?: string };
  plugins: MarketplaceEntry[];
}

/** Parse + validate a marketplace manifest at `rootDir/.claude-plugin/marketplace.json`.
 *  Trust boundary: the manifest is fetched from a remote git source, so we run
 *  Zod parse — invalid manifests get a clear error. */
function readManifest(rootDir: string): MarketplaceManifest {
  const file = join(rootDir, ".claude-plugin", "marketplace.json");
  if (!existsSync(file)) throw new Error(`no .claude-plugin/marketplace.json in ${rootDir}`);
  const schema = z.object({
    name: z.string(),
    owner: z.object({ name: z.string(), url: z.string().optional() }).optional(),
    plugins: z.array(z.object({
      name: z.string().min(1),
      source: z.union([z.string(), z.object({ source: z.string(), ref: z.string().optional(), path: z.string().optional() })]),
      description: z.string().optional(),
      explicit: z.boolean().default(true),
      version: z.string().optional(),
      category: z.string().optional(),
      keywords: z.array(z.string()).optional(),
    })),
  });
  try {
    return schema.parse(JSON.parse(readFileSync(file, "utf-8"))) as MarketplaceManifest;
  } catch (e: any) {
    throw new Error(`invalid marketplace.json in ${rootDir}: ${e?.message ?? e}`);
  }
}

function readRegistry(): Record<string, { id: string; name: string; source: string; addedAt: number; path: string }> {
  if (!existsSync(REGISTRY_FILE)) return {};
  try { return JSON.parse(readFileSync(REGISTRY_FILE, "utf-8")); } catch { return {}; }
}

function writeRegistry(reg: Record<string, { id: string; name: string; source: string; addedAt: number; path: string }>): void {
  const tmp = REGISTRY_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(reg, null, 2));
  renameSync(tmp, REGISTRY_FILE);
}

export interface MarketplaceInfo {
  id: string;
  name: string;
  source: string;
  addedAt: number;
  path: string;
  pluginCount: number;
}

export interface MarketplaceResult {
  ok: boolean;
  id?: string;
  name?: string;
  plugins?: number;
  error?: string;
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

/** Resolve `<pluginName>@<id>` to a source string for plugin-install's
 *  fetchSource. A relative subdir becomes an absolute path; an external git
 *  object becomes a `github:`/URL string. Throws on a missing marketplace,
 *  missing entry, or an unsupported git `path`. */
export function resolveMarketplacePlugin(id: string, pluginName: string): { fetchSource: string } {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  if (!reg[lid]) throw new Error(`marketplace "${id}" not added`);
  const plugin = readManifest(reg[lid].path).plugins.find((p) => p.name === pluginName);
  if (!plugin) throw new Error(`plugin "${pluginName}" not in marketplace "${id}"`);
  const src = plugin.source;
  if (typeof src === "string") {
    return { fetchSource: isAbsolute(src) ? src : resolve(reg[lid].path, src) };
  }
  if (src.path) {
    throw new Error(`external git source with "path" is not supported yet; use a relative subdir source within the marketplace`);
  }
  const s = src.source;
  if (s.startsWith("github:") || /^https?:\/\//.test(s)) return { fetchSource: s };
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return { fetchSource: `github:${s}` };
  return { fetchSource: s };
}
