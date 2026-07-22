/** Claude-Code-style plugin marketplaces.
 *
 *  A marketplace is any git repo (or local dir) carrying a standard
 *  `.claude-plugin/marketplace.json` manifest at its root. `add` clones it
 *  into ~/.lucky/marketplaces/<id>/; `install <plugin>@<market>` then
 *  resolves an entry to a source string and hands it to plugin-install's
 *  normal install pipeline (stage → adapt → copy → hot-load). `update`
 *  re-fetches the source and atomically replaces the clone (keeps the
 *  registry's addedAt); `forceRemoveDeletedPlugins` lets a maintainer
 *  auto-uninstall delisted entries.
 *
 *  Mirrors plugin-install.ts: same getLuckyDir() root, synchronous fs at
 *  this layer (CLI path, not an HTTP route — not subject to the API async
 *  rules). The registry (known_marketplaces.json) is write-on-add/remove, so a
 *  write-rename is enough; no hot-reload/self-healing needed. */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { isAbsolute, join, resolve } from "path";
import { getLuckyDir } from "@/config/index.js";
import { z } from "zod";
import { isReservedMarketplaceName, isOfficialSource } from "./types.js";

const MARKETPLACES_DIR = join(getLuckyDir(), "plugins", "marketplaces");
const REGISTRY_FILE = join(getLuckyDir(), "plugins", "known_marketplaces.json");

/** A marketplace entry's `source` — a relative subdir of the marketplace
 *  repo, a bare github shorthand, a URL, or a CC github object
 *  {source:"github",repo,ref?,sha?}. */
const EntrySourceSchema = z.union([
  z.string(),
  z.object({
    source: z.string(),
    ref: z.string().optional(),
    path: z.string().optional(),
    sha: z.string().optional(),
    repo: z.string().optional(),
  }),
]);

interface MarketplaceEntry {
  name: string;
  source: z.infer<typeof EntrySourceSchema>;
  description?: string;
  explicit?: boolean;
  version?: string;
  category?: string;
  keywords?: string[];
  tags?: string[];
  /** true (default) ⇒ the plugin ships its own plugin.json and marketplace
   *  fields only supplement it; false ⇒ the entry IS the manifest. (CC.) */
  strict?: boolean;
}
interface MarketplaceManifest {
  name: string;
  owner: { name: string; url?: string };
  plugins: MarketplaceEntry[];
  forceRemoveDeletedPlugins?: boolean;
  metadata?: { pluginRoot?: string; version?: string; description?: string };
}

/** Parse + validate a marketplace manifest at `rootDir/.claude-plugin/marketplace.json`.
 *  Trust boundary: the manifest is fetched from a remote git source, so we run
 *  Zod parse — invalid manifests get a clear error. `owner` is REQUIRED (CC). */
function readManifest(rootDir: string): MarketplaceManifest {
  const file = join(rootDir, ".claude-plugin", "marketplace.json");
  if (!existsSync(file)) throw new Error(`no .claude-plugin/marketplace.json in ${rootDir}`);
  const schema = z.object({
    name: z.string().min(1),
    owner: z.object({ name: z.string(), url: z.string().optional() }),
    plugins: z.array(z.object({
      name: z.string().min(1),
      source: EntrySourceSchema,
      description: z.string().optional(),
      explicit: z.boolean().default(true),
      version: z.string().optional(),
      category: z.string().optional(),
      keywords: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      strict: z.boolean().default(true),
    })),
    forceRemoveDeletedPlugins: z.boolean().optional(),
    metadata: z.object({ pluginRoot: z.string().optional(), version: z.string().optional(), description: z.string().optional() }).optional(),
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
 *  is the manifest name lowercased; a duplicate id is refused (remove or
 *  update first). Reserved official names (claude-plugins-official, …) are
 *  rejected unless the source is github.com/anthropics — anti-impersonation. */
export async function addMarketplace(source: string): Promise<MarketplaceResult> {
  if (!existsSync(MARKETPLACES_DIR)) mkdirSync(MARKETPLACES_DIR, { recursive: true });
  const { fetchSource } = await import("./sources.js");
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
    if (isReservedMarketplaceName(id) && !isOfficialSource(source)) {
      return { ok: false, error: `marketplace name "${id}" is reserved for official Anthropic sources` };
    }
    if (readRegistry()[id]) return { ok: false, error: `marketplace "${id}" already added — remove or update first` };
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

/** Re-fetch a marketplace's source and atomically replace its clone. The
 *  manifest name must be stable — a rename is refused (remove + re-add).
 *  Preserves the registry's `addedAt`. */
export async function updateMarketplace(id: string): Promise<MarketplaceResult> {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  const entry = reg[lid];
  if (!entry) return { ok: false, error: `marketplace "${id}" not added` };
  const { fetchSource } = await import("./sources.js");
  let fetched;
  try {
    fetched = await fetchSource(entry.source);
  } catch (e: any) {
    return { ok: false, error: `fetch failed: ${e?.message ?? e}` };
  }
  try {
    const manifest = readManifest(fetched.stagingDir);
    if (manifest.name.toLowerCase() !== lid) {
      return { ok: false, error: `marketplace renamed itself to "${manifest.name}" — remove and re-add` };
    }
    try { rmSync(entry.path, { recursive: true, force: true }); } catch {}
    const { cp } = await import("fs/promises");
    await cp(fetched.stagingDir, entry.path, { recursive: true });
    return { ok: true, id: lid, name: manifest.name, plugins: manifest.plugins.length };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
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

/** Encode a CC github object source into a fetchSource string with ref/sha
 *  carried inline (fetchGit parses `@ref` and `#sha`). */
function encodeGithub(src: { repo?: string; source?: string; ref?: string; sha?: string }): string {
  const repo = src.repo ?? src.source ?? "";
  let out = repo.includes("/") && !repo.startsWith("github:") ? `github:${repo}` : repo;
  if (src.ref) out += `@${src.ref}`;
  if (src.sha) out += `#${src.sha}`;
  return out;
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
  if (src.source === "github" || src.repo) return { fetchSource: encodeGithub(src) };
  const s = src.source;
  if (s.startsWith("github:") || /^https?:\/\//.test(s)) return { fetchSource: s };
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return { fetchSource: `github:${s}` };
  return { fetchSource: s };
}

/** Names of plugins a marketplace lists — used by `plugin update --all` and
 *  the delist sweep to know what each market contributes. */
export function marketplacePluginNames(id: string): string[] {
  const lid = id.toLowerCase();
  const reg = readRegistry();
  if (!reg[lid]) return [];
  try { return readManifest(reg[lid].path).plugins.map((p) => p.name); } catch { return []; }
}
