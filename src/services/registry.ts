/**
 * Pluggable install sources for Skills + MCP.
 *
 * Both Skills and MCP used to be wired to a single hardcoded hub (skills.sh for
 * skills; nothing for MCP). This module generalises that into a list of
 * "sources" — each a small fetch-based adapter behind a uniform `search()`
 * contract — so the settings window can search/install across multiple
 * registries, toggle built-ins on/off, and add custom ones.
 *
 * Two KINDS of source, each with one built-in adapter (selected by `kind`,
 * parameterised by `baseUrl`):
 *
 *   - `skill`  → skills.sh-compatible hub:  GET {base}/api/search?q=…
 *   - `mcp`    → official-registry-compatible endpoint: GET {base}/v0/servers
 *                (the official registry has NO server-side keyword search — it
 *                returns a cursor-paginated list — so we fetch a bounded number
 *                of pages once, cache them for the process, and filter
 *                client-side. A custom mcp source is assumed to speak the same
 *                /v0/servers shape.)
 *
 * User overrides live in `~/.lucky/registries.json` (mirrors the mcp.json /
 * tools.json convention): only the disabled built-in ids + any custom sources.
 * Built-in defaults are defined in code here, never written to disk.
 *
 * Install is NOT centralised here: a skill install downloads files (handled in
 * skill.ts, resolving this hub's baseUrl by registryId); an MCP install just
 * writes the hit's resolved `spec` (handled by the mcp route's existing add).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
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

// ── Built-in sources ─────────────────────────────────────────────
// baseUrl values are ADAPTER DEFAULTS (overridable by a custom source of the
// same id); they are data, not magic numbers baked into call sites.
export const BUILTIN_SOURCES: readonly RegistrySource[] = [
  { id: "skills.sh", kind: "skill", name: "skills.sh", baseUrl: "https://skills.sh", builtin: true },
  { id: "mcp-official", kind: "mcp", name: "MCP Registry · official", baseUrl: "https://registry.modelcontextprotocol.io", builtin: true },
  { id: "models.dev", kind: "provider", name: "models.dev", baseUrl: "https://models.dev/api.json", builtin: true, adapter: "modelsdev" },
];

// ── registries.json (user overrides only) ────────────────────────
interface RegistriesDisk {
  /** Built-in ids the user has turned off. */
  disabled?: string[];
  /** User-added sources. `builtin` is never persisted — custom entries are
   *  by definition not built-ins, so it's forced to false on read. */
  custom?: Array<Omit<RegistrySource, "builtin">>;
}

function loadDisk(): RegistriesDisk {
  try {
    if (!existsSync(REGISTRIES_FILE)) return {};
    return JSON.parse(readFileSync(REGISTRIES_FILE, "utf-8")) as RegistriesDisk;
  } catch {
    return {};
  }
}

function saveDisk(d: RegistriesDisk): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(REGISTRIES_FILE, JSON.stringify(d, null, 2));
}

/** Effective sources for a kind = enabled built-ins + custom sources of that kind. */
export function effectiveSources(kind: RegistryKind): RegistrySource[] {
  const d = loadDisk();
  const disabled = new Set(d.disabled ?? []);
  const builtins = BUILTIN_SOURCES.filter((s) => s.kind === kind && !disabled.has(s.id));
  const customs = (d.custom ?? [])
    .filter((s) => s.kind === kind && s.id && s.baseUrl)
    .map((s) => ({ ...s, builtin: false }));
  return [...builtins, ...customs];
}

/** Every source (both kinds) with its current enabled flag — for the manage UI. */
export function listManageableSources(): Array<RegistrySource & { enabled: boolean }> {
  const d = loadDisk();
  const disabled = new Set(d.disabled ?? []);
  const builtins = BUILTIN_SOURCES.map((s) => ({ ...s, enabled: !disabled.has(s.id) }));
  const customs = (d.custom ?? [])
    .filter((s) => s.id && s.baseUrl)
    .map((s) => ({ ...s, builtin: false, enabled: true }));
  return [...builtins, ...customs];
}

/** Replace the user overrides. Built-ins are reconciled from `sources`'s
 *  enabled flags + custom entries; built-in definitions are never persisted. */
export function setManageableSources(sources: Array<RegistrySource & { enabled: boolean }>): void {
  const disabled = sources.filter((s) => s.builtin && !s.enabled).map((s) => s.id);
  const custom = sources.filter((s) => !s.builtin).map((s) => {
    const { id, kind, name, baseUrl, adapter } = s;
    return adapter ? { id, kind, name, baseUrl, adapter } : { id, kind, name, baseUrl };
  });
  saveDisk({ disabled, custom });
}

/** Resolve a hub's baseUrl by source id (default skills.sh for skills). */
export function sourceBaseUrl(registryId?: string): string {
  const d = loadDisk();
  const all = [...BUILTIN_SOURCES, ...(d.custom ?? [])];
  const found = registryId ? all.find((s) => s.id === registryId) : undefined;
  return found?.baseUrl ?? BUILTIN_SOURCES[0].baseUrl;
}

// ── HTTP helper ──────────────────────────────────────────────────
async function httpGet<T>(url: string): Promise<T> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: c.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return await res.json() as T;
  } finally { clearTimeout(t); }
}

// ── skill adapter (skills.sh-compatible) ─────────────────────────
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

// ── mcp adapter (official-registry-compatible) ───────────────────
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

// Page size + cap for a single search. The official registry exposes a
// server-side `search` (substring on name), so each query is narrow; we still
// follow the cursor to drain a multi-page result set, bounded so a wildcard-y
// query can't crawl forever.
const MCP_PAGE_LIMIT = 50;
const MCP_MAX_PAGES = 4;

// registryType → default runner. The official registry's stdio packages carry
// the package name + host but NOT a pre-resolved command (no transport.command),
// so the command is derived from the host's standard runner. Data, not magic —
// same shape as BUILTIN_SOURCES' baseUrl defaults. Hosts without a known runner
// fall through to null and the UI hides their install button.
const PACKAGE_RUNNERS: Record<string, string> = { npm: "npx", pypi: "uvx" };

/** Map one registry server entry to a connection spec + transport label.
 *  Prefers a remote (http/sse) endpoint; falls back to the first stdio package
 *  whose runner we can resolve (explicit transport.command, then runtimeHint,
 *  then the host's default runner). Servers with neither (or an unsupported
 *  host) return null — the UI then hides the install button rather than
 *  writing a name-only / empty-command entry. */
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
  // Dedupe by server.name across the paginated result set, keeping the
  // isLatest version when several exist (the registry lists every version).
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

// ── Aggregate search across all enabled sources of a kind ─────────
export interface SearchOutcome { results: RegistryHit[]; errors: string[] }

export async function search(kind: RegistryKind, q: string): Promise<SearchOutcome> {
  const sources = effectiveSources(kind);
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
