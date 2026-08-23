import { getLuckyDir } from "../config/defaults.mjs";
import { init_config } from "../config/index.mjs";
import logger, { init_logger } from "../utils/logger.mjs";
import { CURATED_MODELS, PROVIDER_PRESETS } from "./providers/presets.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
//#region src/services/registries.ts
/** Pluggable install sources for Skills + MCP. Each source is a fetch-based
*  adapter behind a uniform `search()` contract so the settings window can
*  search/install across multiple registries, toggle built-ins on/off, and
*  add custom ones. User overrides live in `~/.lucky/registries.json`;
*  built-in defaults are defined in code and never persisted. Install is
*  not centralised — skills download files in skill.ts, MCP writes the
*  hit's `spec` via the mcp route. */
init_config();
init_logger();
const log = logger("registry");
const REGISTRIES_FILE = join(getLuckyDir(), "registries.json");
const TIMEOUT_MS = 3e4;
const TRUST_RANK = {
	builtin: 2,
	trusted: 1,
	community: 0
};
const BUILTIN_SOURCES = [
	{
		id: "github",
		kind: "skill",
		name: "GitHub skill taps (Anthropic/OpenAI/HF/NVIDIA)",
		baseUrl: "https://api.github.com",
		builtin: true,
		adapter: "github"
	},
	{
		id: "skills.sh",
		kind: "skill",
		name: "skills.sh",
		baseUrl: "https://skills.sh",
		builtin: true,
		adapter: "skillsh"
	},
	{
		id: "claude-marketplace",
		kind: "skill",
		name: "Claude marketplace",
		baseUrl: "https://api.github.com",
		builtin: true,
		adapter: "claude-marketplace"
	},
	{
		id: "clawhub",
		kind: "skill",
		name: "ClawHub",
		baseUrl: "https://clawhub.ai/api/v1",
		builtin: true,
		adapter: "clawhub"
	},
	{
		id: "lobehub",
		kind: "skill",
		name: "LobeHub agents",
		baseUrl: "https://chat-agents.lobehub.com",
		builtin: true,
		adapter: "lobehub"
	},
	{
		id: "well-known",
		kind: "skill",
		name: ".well-known/skills",
		baseUrl: "",
		builtin: true,
		adapter: "well-known"
	},
	{
		id: "url",
		kind: "skill",
		name: "Direct SKILL.md URL",
		baseUrl: "",
		builtin: true,
		adapter: "url"
	},
	{
		id: "mcp-official",
		kind: "mcp",
		name: "MCP Registry · official",
		baseUrl: "https://registry.modelcontextprotocol.io",
		builtin: true,
		adapter: "official"
	},
	{
		id: "mcp-catalog",
		kind: "mcp",
		name: "Built-in MCP catalog",
		baseUrl: "",
		builtin: true,
		adapter: "catalog"
	},
	{
		id: "provider-presets",
		kind: "provider",
		name: "Provider presets",
		baseUrl: "",
		builtin: true,
		adapter: "presets"
	},
	{
		id: "models.dev",
		kind: "provider",
		name: "models.dev",
		baseUrl: "https://models.dev/api.json",
		builtin: true,
		adapter: "modelsdev"
	}
];
/** Built-in MCP catalog entries — curated servers shipped with lucky.
*  These are individual servers (not searchable sources); returned directly
*  by the "catalog" MCP adapter in {@link search}. Each carries its
*  pre-resolved connection spec. */
const BUILTIN_MCP_ENTRIES = [
	{
		id: "linear",
		identifier: "catalog/linear",
		registryId: "mcp-catalog",
		name: "linear",
		description: "Find, create, and update Linear issues, projects, and comments.",
		source: "https://linear.app/docs/mcp",
		trust: "builtin",
		spec: {
			url: "https://mcp.linear.app/mcp",
			auth: "oauth"
		},
		transport: "http"
	},
	{
		id: "n8n",
		identifier: "catalog/n8n",
		registryId: "mcp-catalog",
		name: "n8n",
		description: "Manage and inspect n8n workflows (stdio bridge, no public port).",
		source: "https://github.com/CyberSamuraiX/hermes-n8n-mcp",
		trust: "builtin",
		spec: {
			command: "npx",
			args: ["-y", "hermes-n8n-mcp"]
		},
		transport: "stdio"
	},
	{
		id: "unreal-engine",
		identifier: "catalog/unreal-engine",
		registryId: "mcp-catalog",
		name: "unreal-engine",
		description: "Drive the Unreal Engine 5.8 editor over its local MCP server.",
		source: "https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor",
		trust: "builtin",
		spec: { url: "http://127.0.0.1:8000/mcp" },
		transport: "http"
	}
];
async function loadDisk() {
	try {
		return JSON.parse(await readFile(REGISTRIES_FILE, "utf-8"));
	} catch {
		return {};
	}
}
/** Effective sources for a kind = enabled built-ins + custom sources of that kind. */
async function effectiveSources(kind) {
	const d = await loadDisk();
	const disabled = new Set(d.disabled ?? []);
	const builtins = BUILTIN_SOURCES.filter((s) => s.kind === kind && !disabled.has(s.id));
	const customs = (d.custom ?? []).filter((s) => s.kind === kind && s.id && s.baseUrl).map((s) => ({
		...s,
		builtin: false
	}));
	return [...builtins, ...customs];
}
/** Resolve a hub's baseUrl by source id (default skills.sh for skills). */
async function sourceBaseUrl(registryId) {
	const d = await loadDisk();
	const all = [...BUILTIN_SOURCES, ...d.custom ?? []];
	return (registryId ? all.find((s) => s.id === registryId) : void 0)?.baseUrl ?? BUILTIN_SOURCES[0].baseUrl;
}
async function httpGet(url) {
	const c = new AbortController();
	const t = setTimeout(() => c.abort(), TIMEOUT_MS);
	try {
		const res = await fetch(url, { signal: c.signal });
		if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
		return await res.json();
	} finally {
		clearTimeout(t);
	}
}
const MCP_PAGE_LIMIT = 50;
const MCP_MAX_PAGES = 4;
const PACKAGE_RUNNERS = {
	npm: "npx",
	pypi: "uvx"
};
/** Map one registry server entry to a connection spec + transport label.
*  Prefers a remote (http/sse) endpoint; falls back to the first stdio
*  package whose runner we can resolve (transport.command → runtimeHint →
*  host's default runner). Servers with neither return null — the UI hides
*  the install button rather than writing a name-only entry. */
function specFromOfficial(s) {
	const remote = s.remotes?.find((r) => r.url);
	if (remote) {
		const type = remote.type === "sse" ? "sse" : "http";
		return {
			spec: {
				url: remote.url,
				type
			},
			transport: type
		};
	}
	const pkg = s.packages?.find((p) => p.transport?.type === "stdio");
	if (pkg) {
		const command = pkg.transport?.command ?? pkg.runtimeHint ?? (pkg.registryType ? PACKAGE_RUNNERS[pkg.registryType] : void 0);
		if (command && pkg.identifier) return {
			spec: {
				command,
				args: [...(pkg.runtimeArguments ?? []).map((a) => a.value).filter((v) => !!v), pkg.identifier]
			},
			transport: "stdio"
		};
	}
	return null;
}
async function mcpOfficialSearch(src, q) {
	const k = q.trim();
	if (k.length < 2) return [];
	const byName = /* @__PURE__ */ new Map();
	let cursor;
	for (let page = 0; page < MCP_MAX_PAGES; page++) {
		const params = new URLSearchParams({
			limit: String(MCP_PAGE_LIMIT),
			search: k
		});
		if (cursor) params.set("cursor", cursor);
		const j = await httpGet(`${src.baseUrl}/v0/servers?${params.toString()}`);
		for (const e of j.servers ?? []) {
			const n = e.server?.name;
			if (!n) continue;
			const cur = byName.get(n);
			const curLatest = cur?._meta?.["io.modelcontextprotocol.registry/official"]?.isLatest;
			const eLatest = e._meta?.["io.modelcontextprotocol.registry/official"]?.isLatest;
			if (!cur || !curLatest && eLatest) byName.set(n, e);
		}
		cursor = j.metadata?.nextCursor;
		if (!cursor) break;
	}
	const hits = [];
	for (const e of byName.values()) {
		const s = e.server;
		const resolved = specFromOfficial(s);
		hits.push({
			id: s.name,
			identifier: s.name,
			registryId: src.id,
			name: s.title ?? s.name.split("/").pop() ?? s.name,
			description: s.description,
			source: s.name,
			trust: "community",
			...resolved ? {
				spec: resolved.spec,
				transport: resolved.transport
			} : {}
		});
	}
	return hits.slice(0, 50);
}
function catalogMcpSearch(q) {
	const query = q.trim().toLowerCase();
	if (query.length < 2) return [...BUILTIN_MCP_ENTRIES];
	return BUILTIN_MCP_ENTRIES.filter((e) => {
		return `${e.name} ${e.description} ${e.source}`.toLowerCase().includes(query);
	});
}
async function providerModelsdevSearch(src, q) {
	return [];
}
function presetProviderSearch(src, q) {
	const query = q.trim().toLowerCase();
	if (query.length < 2) return PROVIDER_PRESETS.map((p) => ({
		id: p.id,
		identifier: `preset/${p.id}`,
		registryId: src.id,
		name: p.name,
		description: `${p.baseUrl} · ${CURATED_MODELS[p.id]?.length ?? 0} models`,
		source: "built-in presets",
		trust: "builtin"
	}));
	return PROVIDER_PRESETS.filter((p) => {
		const models = CURATED_MODELS[p.id] ?? [];
		return `${p.id} ${p.name} ${p.baseUrl} ${models.join(" ")}`.toLowerCase().includes(query);
	}).map((p) => ({
		id: p.id,
		identifier: `preset/${p.id}`,
		registryId: src.id,
		name: p.name,
		description: `${p.baseUrl} · ${CURATED_MODELS[p.id]?.length ?? 0} models`,
		source: "built-in presets",
		trust: "builtin"
	}));
}
/** Parallel fan-out with overall deadline (hermes `unified_search`,
*  `skills_hub.py:4196`).  Each source runs via its adapter; stragglers past
*  the deadline are abandoned (never block the caller).  Results are
*  deduplicated by `identifier`, preferring higher trust rank. */
async function search(kind, q) {
	const sources = await effectiveSources(kind);
	if (sources.length === 0) return {
		results: [],
		errors: []
	};
	const results = [];
	const errors = [];
	const SEARCH_TIMEOUT_MS = 15e3;
	const jobs = sources.map(async (src) => {
		try {
			const adapter = src.adapter ?? (src.kind === "skill" ? "skillsh" : src.kind === "mcp" ? "official" : "modelsdev");
			let searchP;
			if (src.kind === "skill") {
				const { SKILL_ADAPTERS } = await import("./skills/sources/index.mjs");
				searchP = (SKILL_ADAPTERS[adapter ?? "skillsh"] ?? SKILL_ADAPTERS.skillsh).search(src, q);
			} else if (src.kind === "mcp") searchP = adapter === "catalog" ? Promise.resolve(catalogMcpSearch(q)) : mcpOfficialSearch(src, q);
			else searchP = adapter === "presets" ? Promise.resolve(presetProviderSearch(src, q)) : adapter === "openai" || adapter === "anthropic" ? Promise.resolve([]) : providerModelsdevSearch(src, q);
			return await Promise.race([searchP, new Promise((r) => setTimeout(() => r([]), SEARCH_TIMEOUT_MS))]);
		} catch (e) {
			const msg = `${src.name}: ${e?.message ?? String(e)}`;
			errors.push(msg);
			log.warn({
				src: src.id,
				err: e?.message ?? String(e)
			}, "registry search failed");
			return [];
		}
	});
	const settled = await Promise.allSettled(jobs);
	for (const s of settled) if (s.status === "fulfilled") results.push(...s.value);
	const seen = /* @__PURE__ */ new Map();
	for (const r of results) {
		const cur = seen.get(r.identifier);
		if (!cur) seen.set(r.identifier, r);
		else if ((TRUST_RANK[r.trust] ?? 0) > (TRUST_RANK[cur.trust] ?? 0)) seen.set(r.identifier, r);
	}
	return {
		results: [...seen.values()],
		errors
	};
}
/** Resolve the skill adapter for a given registry id (for use by skill.ts install). */
async function resolveSkillAdapter(registryId) {
	const adapter = (BUILTIN_SOURCES.find((s) => s.id === registryId) ?? { adapter: "skillsh" }).adapter ?? "skillsh";
	const { SKILL_ADAPTERS } = await import("./skills/sources/index.mjs");
	return SKILL_ADAPTERS[adapter] ?? SKILL_ADAPTERS.skillsh;
}
//#endregion
export { BUILTIN_MCP_ENTRIES, BUILTIN_SOURCES, TRUST_RANK, effectiveSources, resolveSkillAdapter, search, sourceBaseUrl };
