import { checkGithubReachable } from "./github.mjs";
//#region src/services/skills/sources/claude-marketplace.ts
const TIMEOUT_MS = 3e4;
const KNOWN_MARKETPLACES = ["anthropics/skills", "aiskillstore/marketplace"];
async function githubRawFetch(repo, path) {
	const url = `https://api.github.com/repos/${repo}/contents/${path}`;
	const c = new AbortController();
	const t = setTimeout(() => c.abort(), TIMEOUT_MS);
	try {
		const res = await fetch(url, {
			signal: c.signal,
			headers: { Accept: "application/vnd.github.v3.raw" }
		});
		if (!res.ok) return null;
		return await res.text();
	} catch {
		return null;
	} finally {
		clearTimeout(t);
	}
}
const claudeMarketplaceAdapter = {
	async search(src, q) {
		if (!await checkGithubReachable()) return [];
		const query = q.trim().toLowerCase();
		if (query.length < 2) return [];
		const hits = [];
		for (const repo of KNOWN_MARKETPLACES) try {
			const raw = await githubRawFetch(repo, ".claude-plugin/marketplace.json");
			if (!raw) continue;
			const idx = JSON.parse(raw);
			const entries = idx.entries ?? idx.skills ?? [];
			for (const e of entries) {
				if (!`${e.name} ${e.description ?? ""}`.toLowerCase().includes(query)) continue;
				const skillPath = e.path ?? e.name;
				const identifier = e.identifier ?? `${repo}/${skillPath}`;
				repo.split("/");
				const trusted = repo === "anthropics/skills" || repo === "aiskillstore/marketplace" ? "trusted" : "community";
				hits.push({
					id: identifier,
					identifier,
					registryId: src.id,
					name: e.name,
					description: e.description,
					source: repo,
					trust: trusted
				});
			}
		} catch {
			continue;
		}
		return hits;
	},
	async fetch(id, _src) {
		const { SKILL_ADAPTERS } = await import("./index.mjs");
		if (id.split("/").length < 3) throw new Error(`invalid marketplace id "${id}"`);
		return SKILL_ADAPTERS.github.fetch(id, {
			baseUrl: "https://api.github.com",
			adapter: "github"
		});
	}
};
//#endregion
export { claudeMarketplaceAdapter };
