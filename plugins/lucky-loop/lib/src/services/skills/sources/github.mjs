import { getLuckyDir } from "../../../config/defaults.mjs";
import { init_config } from "../../../config/index.mjs";
import logger, { init_logger } from "../../../utils/logger.mjs";
import { referencedSupportPaths } from "./support-files.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
//#region src/services/skills/sources/github.ts
/** GitHub skill taps adapter -- multi-vendor GitHub skill taps adapter
*  .
*
*  Enumerates skill directories across `DEFAULT_TAPS` via the GitHub Contents
*  API, fetches SKILL.md per directory (inspect), and does in-memory substring
*  matching for search.  `fetch` retrieves SKILL.md + any referenced support
*  files validated against the Git Trees API (reject non-blob / symlink).
*
*  Trust: repos in `TRUSTED_REPOS` → "trusted"; all others → "community".
*  Identifier format: `owner/repo/<path>/dir`. */
init_config();
init_logger();
const log = logger("github-adapter");
/** Each tap is a {repo, path} tuple — `path` is the in-repo directory,
*  empty string means repo root. */
const DEFAULT_TAPS = [
	{
		repo: "openai/skills",
		path: "skills/.curated"
	},
	{
		repo: "openai/skills",
		path: "skills/.system"
	},
	{
		repo: "anthropics/skills",
		path: "skills"
	},
	{
		repo: "huggingface/skills",
		path: "skills"
	},
	{
		repo: "NVIDIA/skills",
		path: "skills"
	},
	{
		repo: "garrytan/gstack",
		path: ""
	}
];
/** Repos whose skills get "trusted" trust (skills_guard.py:44). */
const TRUSTED_REPOS = /* @__PURE__ */ new Set([
	"openai/skills",
	"anthropics/skills",
	"huggingface/skills",
	"NVIDIA/skills"
]);
/** Per-tap provider label (skills_hub.py:503). */
const GITHUB_TAP_PROVIDERS = {
	"openai/skills": "OpenAI",
	"anthropics/skills": "Anthropic",
	"huggingface/skills": "HuggingFace",
	"NVIDIA/skills": "NVIDIA",
	"voltagent/awesome-agent-skills": "VoltAgent",
	"garrytan/gstack": "gstack",
	"minimax-ai/cli": "MiniMax"
};
const TIMEOUT_MS = 3e4;
const MAX_RETRIES = 3;
const INDEX_CACHE_TTL_MS = 36e5;
const CACHE_DIR = join(getLuckyDir(), "cache", "github-taps");
function cacheKey(repo, path) {
	return `${repo.replace(/\//g, "_")}_${path.replace(/\//g, "_") || "root"}`;
}
async function readCache(repo, path) {
	try {
		const raw = JSON.parse(await readFile(join(CACHE_DIR, `${cacheKey(repo, path)}.json`), "utf-8"));
		if (Date.now() - raw.ts < INDEX_CACHE_TTL_MS) return raw;
	} catch {}
	return null;
}
async function githubGetRaw(repo, path) {
	const url = `https://api.github.com/repos/${repo}/contents/${path}`;
	for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
		const c = new AbortController();
		const t = setTimeout(() => c.abort(), TIMEOUT_MS);
		try {
			const res = await fetch(url, {
				signal: c.signal,
				headers: { Accept: "application/vnd.github.v3.raw" }
			});
			clearTimeout(t);
			if (res.status === 403 || res.status === 429) {
				const retryAfter = res.headers.get("retry-after");
				const rateLimitReset = res.headers.get("x-ratelimit-reset");
				const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1e3 : rateLimitReset ? Math.max(0, parseInt(rateLimitReset, 10) * 1e3 - Date.now()) : 5e3;
				if (attempt < MAX_RETRIES) {
					await new Promise((r) => setTimeout(r, Math.min(waitMs, 3e4)));
					continue;
				}
			}
			if (res.status >= 500 && attempt < MAX_RETRIES) {
				await new Promise((r) => setTimeout(r, Math.min(1e3 * 2 ** attempt, 3e4)));
				continue;
			}
			return {
				ok: res.ok,
				body: await res.text(),
				status: res.status
			};
		} catch (e) {
			clearTimeout(t);
			if (attempt < MAX_RETRIES) {
				await new Promise((r) => setTimeout(r, Math.min(1e3 * 2 ** attempt, 3e4)));
				continue;
			}
			return {
				ok: false,
				body: String(e?.message ?? e),
				status: 0
			};
		}
	}
	return {
		ok: false,
		body: "max retries",
		status: 0
	};
}
async function githubGetJson(repo, path) {
	const r = await githubGetRaw(repo, path);
	if (!r.ok) return null;
	try {
		return JSON.parse(r.body);
	} catch {
		return null;
	}
}
function parseFrontmatterQuick(md) {
	const m = md.match(/^---\n([\s\S]*?)\n---/);
	if (!m) return null;
	const yaml = m[1];
	return {
		name: yaml.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? "",
		description: yaml.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "",
		tags: (yaml.match(/^tags:\s*\[([^\]]*)\]/m)?.[1] ?? "").split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean)
	};
}
async function inspectSkill(repo, skillPath, provider) {
	const raw = await githubGetRaw(repo, `${skillPath}/SKILL.md`);
	if (!raw.ok) return null;
	const meta = parseFrontmatterQuick(raw.body);
	if (!meta) return null;
	return {
		identifier: `${repo}/${skillPath}`,
		name: (meta.name || skillPath.split("/").pop()) ?? skillPath,
		description: meta.description,
		tags: meta.tags,
		provider
	};
}
async function quickSearch(src, q) {
	const query = q.trim().toLowerCase();
	if (query.length < 2) return [];
	const hits = [];
	const seen = /* @__PURE__ */ new Set();
	for (const tap of DEFAULT_TAPS) try {
		const cached = await readCache(tap.repo, tap.path);
		if (cached) {
			for (const s of cached.skills) {
				if (!`${s.name} ${s.description} ${s.tags.join(" ")}`.toLowerCase().includes(query)) continue;
				if (seen.has(s.identifier)) continue;
				seen.add(s.identifier);
				hits.push({
					id: s.identifier,
					identifier: s.identifier,
					registryId: src.id,
					name: s.name,
					description: s.description,
					source: tap.repo,
					trust: TRUSTED_REPOS.has(tap.repo) ? "trusted" : "community"
				});
			}
			continue;
		}
		const entries = await githubGetJson(tap.repo, tap.path.replace(/\/$/, ""));
		if (!entries) continue;
		const provider = GITHUB_TAP_PROVIDERS[tap.repo] ?? tap.repo.split("/")[0];
		for (const entry of entries) {
			if (entry.type !== "dir") continue;
			const dirName = entry.name;
			if (dirName.startsWith(".") || dirName.startsWith("_")) continue;
			if (!dirName.toLowerCase().includes(query)) continue;
			const skillPath = tap.path ? `${tap.path}/${dirName}` : dirName;
			const identifier = `${tap.repo}/${skillPath}`;
			if (seen.has(identifier)) continue;
			seen.add(identifier);
			try {
				const meta = await inspectSkill(tap.repo, skillPath, provider);
				hits.push({
					id: identifier,
					identifier,
					registryId: src.id,
					name: meta?.name ?? dirName,
					description: meta?.description ?? "",
					source: tap.repo,
					trust: TRUSTED_REPOS.has(tap.repo) ? "trusted" : "community"
				});
			} catch {
				continue;
			}
		}
	} catch (e) {
		log.debug({
			repo: tap.repo,
			err: e?.message
		}, "tap search failed");
	}
	return hits;
}
let githubReachable = null;
async function checkGithubReachable() {
	if (githubReachable !== null) return githubReachable;
	const { lookup } = await import("node:dns");
	if (!await new Promise((resolve) => {
		lookup("api.github.com", (err, addr) => {
			if (err || !addr) return resolve(false);
			resolve(addr !== "127.0.0.1" && addr !== "::1" && addr !== "0.0.0.0");
		});
	})) {
		githubReachable = false;
		return false;
	}
	try {
		const res = await fetch("https://api.github.com/", {
			signal: AbortSignal.timeout(5e3),
			method: "HEAD"
		});
		githubReachable = res.ok || res.status === 403;
	} catch {
		githubReachable = false;
	}
	if (!githubReachable) setTimeout(() => {
		githubReachable = null;
	}, 3e5);
	return githubReachable;
}
const githubAdapter = {
	async search(src, q) {
		if (!await checkGithubReachable()) return [];
		return quickSearch(src, q);
	},
	async fetch(id) {
		if (!await checkGithubReachable()) throw new Error("GitHub API is unreachable");
		const parts = id.split("/");
		if (parts.length < 3) throw new Error(`invalid github id "${id}"`);
		const repo = `${parts[0]}/${parts[1]}`;
		const skillPath = parts.slice(2).join("/");
		const skillMdRaw = await githubGetRaw(repo, `${skillPath}/SKILL.md`);
		if (!skillMdRaw.ok) throw new Error(`SKILL.md fetch failed for ${id} (HTTP ${skillMdRaw.status})`);
		const skillMd = skillMdRaw.body;
		const refs = referencedSupportPaths(skillMd);
		if (refs === null) throw new Error(`suspicious path reference in ${id} — aborting`);
		const files = [{
			path: "SKILL.md",
			contents: skillMd
		}];
		if (refs.size > 0) {
			await githubGetJson(repo, "");
			const repoMetaUrl = `https://api.github.com/repos/${repo}`;
			let defaultBranch = "main";
			{
				const c = new AbortController();
				const t = setTimeout(() => c.abort(), TIMEOUT_MS);
				try {
					const res = await fetch(repoMetaUrl, { signal: c.signal });
					if (res.ok) defaultBranch = (await res.json()).default_branch ?? "main";
				} finally {
					clearTimeout(t);
				}
			}
			await githubGetJson(repo, `../../../repos/${repo}/git/trees/${defaultBranch}?recursive=1`);
			let treeEntries = null;
			{
				const treeUrl = `https://api.github.com/repos/${repo}/git/trees/${defaultBranch}?recursive=1`;
				const c = new AbortController();
				const t = setTimeout(() => c.abort(), TIMEOUT_MS);
				try {
					const res = await fetch(treeUrl, { signal: c.signal });
					if (res.ok) {
						const data = await res.json();
						if (!data.truncated && data.tree) {
							treeEntries = /* @__PURE__ */ new Map();
							for (const entry of data.tree) if (entry.path) treeEntries.set(entry.path, entry);
						}
					}
				} finally {
					clearTimeout(t);
				}
			}
			const prefix = skillPath.replace(/\/$/, "");
			for (const relPath of [...refs].sort()) {
				const itemPath = `${prefix}/${relPath}`;
				if (treeEntries) {
					const item = treeEntries.get(itemPath);
					if (!item) throw new Error(`referenced file "${relPath}" not found in tree for ${id}`);
					if (item.type !== "blob") throw new Error(`referenced file "${relPath}" is not a blob for ${id}`);
					if (item.mode === "120000") throw new Error(`referenced file "${relPath}" is a symlink for ${id}`);
				}
				const fileRaw = await githubGetRaw(repo, itemPath);
				if (!fileRaw.ok) throw new Error(`referenced file "${relPath}" fetch failed for ${id}`);
				files.push({
					path: relPath,
					contents: fileRaw.body
				});
			}
		}
		return {
			files,
			source: repo
		};
	}
};
//#endregion
export { checkGithubReachable, githubAdapter };
