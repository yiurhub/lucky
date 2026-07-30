/** Pluggable install sources for Skills + MCP. Each source is a fetch-based
 *  adapter behind a uniform `search()` contract so the settings window can
 *  search/install across multiple registries, toggle built-ins on/off, and
 *  add custom ones. User overrides live in `~/.lucky/registries.json`;
 *  built-in defaults are defined in code and never persisted. Install is
 *  not centralised — skills download files in skill.ts, MCP writes the
 *  hit's `spec` via the mcp route. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getLuckyDir } from "@/config/index.js";
import type { McpServerSpec } from "@/config/schemas.js";
import logger from "@/utils/logger.js";

const log = logger("registry");
const REGISTRIES_FILE = join(getLuckyDir(), "registries.json");
const TIMEOUT_MS = 30_000;

export type RegistryKind = "skill" | "mcp" | "provider";

export interface RegistrySource {
  id: string;
  kind: RegistryKind;
  name: string;
  baseUrl: string;
  /** true = code-defined default; false = user-added via registries.json */
  builtin: boolean;
  /** Provider sources only — selects which adapter parses the catalog.
   *  - 'modelsdev'   : models.dev JSON dump (default)
   *  - 'openai'      : OpenAI-compatible GET /v1/models
   *  - 'anthropic'   : Anthropic-style GET /v1/models
   *  Undefined is treated as 'modelsdev' for kind:'provider'. */
  adapter?: "modelsdev" | "openai" | "anthropic";
}

export interface RegistryHit {
  /** Install id: skill hub id (`owner/repo/slug`) or MCP registry name. */
  id: string;
  /** Which source produced this hit (so install knows where to resolve). */
  registryId: string;
  name: string;
  description?: string;
  /** Namespace / owner-repo, for display. */
  source: string;
  installs?: number;
  /** MCP only: resolved connection spec, written verbatim on install. */
  spec?: McpServerSpec;
  /** MCP only: transport label for the card badge. */
  transport?: string;
}

// Built-in sources — baseUrl values are adapter defaults, overridable by a
// custom source of the same id.
export const BUILTIN_SOURCES: readonly RegistrySource[] = [
  { id: "skills.sh", kind: "skill", name: "skills.sh", baseUrl: "https://skills.sh", builtin: true },
  { id: "mcp-official", kind: "mcp", name: "MCP Registry · official", baseUrl: "https://registry.modelcontextprotocol.io", builtin: true },
  { id: "models.dev", kind: "provider", name: "models.dev", baseUrl: "https://models.dev/api.json", builtin: true, adapter: "modelsdev" },
];

interface RegistriesDisk {
  /** Built-in ids the user has turned off. */
  disabled?: string[];
  /** User-added sources. `builtin` is never persisted — custom entries are
   *  by definition not built-ins, so it's forced to false on read. */
  custom?: Array<Omit<RegistrySource, "builtin">>;
}

async function loadDisk(): Promise<RegistriesDisk> {
  try {
    return JSON.parse(await readFile(REGISTRIES_FILE, "utf-8")) as RegistriesDisk;
  } catch {
    return {};
  }
}

async function saveDisk(d: RegistriesDisk): Promise<void> {
  await mkdir(getLuckyDir(), { recursive: true });
  await writeFile(REGISTRIES_FILE, JSON.stringify(d, null, 2));
}

/** Effective sources for a kind = enabled built-ins + custom sources of that kind. */
export async function effectiveSources(kind: RegistryKind): Promise<RegistrySource[]> {
  const d = await loadDisk();
  const disabled = new Set(d.disabled ?? []);
  const builtins = BUILTIN_SOURCES.filter((s) => s.kind === kind && !disabled.has(s.id));
  const customs = (d.custom ?? [])
    .filter((s) => s.kind === kind && s.id && s.baseUrl)
    .map((s) => ({ ...s, builtin: false }));
  return [...builtins, ...customs];
}

/** Every source (both kinds) with its current enabled flag — for the manage UI. */
export async function listManageableSources(): Promise<Array<RegistrySource & { enabled: boolean }>> {
  const d = await loadDisk();
  const disabled = new Set(d.disabled ?? []);
  const builtins = BUILTIN_SOURCES.map((s) => ({ ...s, enabled: !disabled.has(s.id) }));
  const customs = (d.custom ?? [])
    .filter((s) => s.id && s.baseUrl)
    .map((s) => ({ ...s, builtin: false, enabled: true }));
  return [...builtins, ...customs];
}

/** Replace the user overrides. Built-ins are reconciled from `sources`'s
 *  enabled flags + custom entries; built-in definitions are never persisted. */
export async function setManageableSources(sources: Array<RegistrySource & { enabled: boolean }>): Promise<void> {
  const disabled = sources.filter((s) => s.builtin && !s.enabled).map((s) => s.id);
  const custom = sources.filter((s) => !s.builtin).map((s) => {
    const { id, kind, name, baseUrl, adapter } = s;
    return adapter ? { id, kind, name, baseUrl, adapter } : { id, kind, name, baseUrl };
  });
  await saveDisk({ disabled, custom });
}

/** Resolve a hub's baseUrl by source id (default skills.sh for skills). */
export async function sourceBaseUrl(registryId?: string): Promise<string> {
  const d = await loadDisk();
  const all = [...BUILTIN_SOURCES, ...(d.custom ?? [])];
  const found = registryId ? all.find((s) => s.id === registryId) : undefined;
  return found?.baseUrl ?? BUILTIN_SOURCES[0].baseUrl;
}

// HTTP helper with timeout — aborts the request when TIMEOUT_MS elapses.
async function httpGet<T>(url: string): Promise<T> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: c.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return await res.json() as T;
  } finally { clearTimeout(t); }
}

// Skill adapter — skills.sh-compatible hub: GET {base}/api/search?q=…
interface SkillHubHit { id: string; skillId: string; name: string; source: string; installs: number }
async function skillHubSearch(src: RegistrySource, q: string): Promise<RegistryHit[]> {
  const query = q.trim();
  if (query.length < 2) return [];
  const j = await httpGet<{ skills: SkillHubHit[] }>(`${src.baseUrl}/api/search?q=${encodeURIComponent(query)}`);
  return (j.skills ?? []).map((s) => ({
    id: s.id, registryId: src.id, name: s.name,
    source: s.source, installs: s.installs,
  }));
}

// MCP adapter — official-registry-compatible: GET {base}/v0/servers.
// No server-side keyword search exists, so we page-bounded-fetch and dedupe.
interface OfficialRemote { type?: string; url: string }
interface OfficialPkgArg { value?: string; type?: string }
interface OfficialPackage {
  /** Package host — "npm" | "pypi" | "oci" | … selects the default runner. */
  registryType?: string;
  /** Package name on that host (what npx/uvx invokes). */
  identifier?: string;
  /** Explicit runner hint ("npx", "uvx", …) when the registry names one. */
  runtimeHint?: string;
  /** Runner flags preceding the package name (e.g. npx's `-y`). */
  runtimeArguments?: OfficialPkgArg[];
  transport?: { type?: string; command?: string; args?: string[] };
}
interface OfficialServer {
  server: {
    name: string; title?: string; description?: string; version?: string;
    remotes?: OfficialRemote[];
    packages?: OfficialPackage[];
  };
  _meta?: Record<string, { isLatest?: boolean }>;
}
interface OfficialResp { servers?: OfficialServer[]; metadata?: { nextCursor?: string } }

// Page size + cap for a single search. The registry exposes a server-side
// `search` (substring on name) but the cursor may still spill to multiple
// pages — bounded so a wildcard-y query can't crawl forever.
const MCP_PAGE_LIMIT = 50;
const MCP_MAX_PAGES = 4;

// registryType → default runner. The registry's stdio packages carry the
// package name + host but NOT a pre-resolved command, so the command is
// derived from the host's standard runner. Hosts without a known runner
// return null and the UI hides their install button.
const PACKAGE_RUNNERS: Record<string, string> = { npm: "npx", pypi: "uvx" };

/** Map one registry server entry to a connection spec + transport label.
 *  Prefers a remote (http/sse) endpoint; falls back to the first stdio
 *  package whose runner we can resolve (transport.command → runtimeHint →
 *  host's default runner). Servers with neither return null — the UI hides
 *  the install button rather than writing a name-only entry. */
function specFromOfficial(s: OfficialServer["server"]): { spec: McpServerSpec; transport: string } | null {
  const remote = s.remotes?.find((r) => r.url);
  if (remote) {
    // "streamable-http" maps to http (the SDK falls back); sse stays sse.
    const type = remote.type === "sse" ? "sse" : "http";
    return { spec: { url: remote.url, type }, transport: type };
  }
  const pkg = s.packages?.find((p) => p.transport?.type === "stdio");
  if (pkg) {
    const command = pkg.transport?.command ?? pkg.runtimeHint
      ?? (pkg.registryType ? PACKAGE_RUNNERS[pkg.registryType] : undefined);
    if (command && pkg.identifier) {
      const args = [
        ...(pkg.runtimeArguments ?? []).map((a) => a.value).filter((v): v is string => !!v),
        pkg.identifier,
      ];
      return { spec: { command, args }, transport: "stdio" };
    }
  }
  return null;
}

async function mcpOfficialSearch(src: RegistrySource, q: string): Promise<RegistryHit[]> {
  const k = q.trim();
  if (k.length < 2) return [];
  // Dedupe by server.name, keeping the isLatest version (the registry
  // lists every version).
  const byName = new Map<string, OfficialServer>();
  let cursor: string | undefined;
  for (let page = 0; page < MCP_MAX_PAGES; page++) {
    const params = new URLSearchParams({ limit: String(MCP_PAGE_LIMIT), search: k });
    if (cursor) params.set("cursor", cursor);
    const j = await httpGet<OfficialResp>(`${src.baseUrl}/v0/servers?${params.toString()}`);
    for (const e of j.servers ?? []) {
      const n = e.server?.name;
      if (!n) continue;
      const cur = byName.get(n);
      const curLatest = cur?._meta?.["io.modelcontextprotocol.registry/official"]?.isLatest;
      const eLatest = e._meta?.["io.modelcontextprotocol.registry/official"]?.isLatest;
      if (!cur || (!curLatest && eLatest)) byName.set(n, e);
    }
    cursor = j.metadata?.nextCursor;
    if (!cursor) break;
  }
  const hits: RegistryHit[] = [];
  for (const e of byName.values()) {
    const s = e.server;
    const resolved = specFromOfficial(s);
    hits.push({
      id: s.name,
      registryId: src.id,
      name: s.title ?? s.name.split("/").pop() ?? s.name,
      description: s.description,
      source: s.name,
      ...(resolved ? { spec: resolved.spec, transport: resolved.transport } : {}),
    });
  }
  return hits.slice(0, 50);
}

// Aggregate search across all enabled sources of a kind.
export interface SearchOutcome { results: RegistryHit[]; errors: string[] }

export async function search(kind: RegistryKind, q: string): Promise<SearchOutcome> {
  const sources = await effectiveSources(kind);
  const results: RegistryHit[] = [];
  const errors: string[] = [];
  await Promise.all(
    sources.map(async (src) => {
      try {
        const adapter = src.kind === "skill" ? skillHubSearch : mcpOfficialSearch;
        results.push(...(await adapter(src, q)));
      } catch (e: any) {
        const msg = `${src.name}: ${e?.message ?? String(e)}`;
        errors.push(msg);
        log.warn({ src: src.id, err: e?.message ?? String(e) }, "registry search failed");
      }
    }),
  );
  return { results, errors };
}
