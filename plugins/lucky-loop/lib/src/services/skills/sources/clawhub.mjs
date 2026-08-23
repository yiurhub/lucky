//#region src/services/skills/sources/clawhub.ts
const TIMEOUT_MS = 3e4;
const SEARCH_LIMIT = 20;
async function httpGet(url, retries = 2) {
	for (let attempt = 0; attempt <= retries; attempt++) {
		const c = new AbortController();
		const t = setTimeout(() => c.abort(), TIMEOUT_MS);
		try {
			const res = await fetch(url, { signal: c.signal });
			if (res.status === 429) {
				const retryAfter = parseInt(res.headers.get("retry-after") ?? "5", 10);
				clearTimeout(t);
				if (attempt < retries) {
					await new Promise((r) => setTimeout(r, Math.min(retryAfter * 1e3, 3e4)));
					continue;
				}
				throw new Error("rate limited");
			}
			if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
			return await res.json();
		} finally {
			clearTimeout(t);
		}
	}
	throw new Error("max retries exceeded");
}
const clawhubAdapter = {
	async search(src, q) {
		const query = q.trim();
		if (query.length < 2) return [];
		try {
			const j = await httpGet(`${src.baseUrl}/skills?search=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`);
			return (j.items ?? j.skills ?? j.data ?? []).map((s) => ({
				id: `clawhub/${s.slug}`,
				identifier: `clawhub/${s.slug}`,
				registryId: src.id,
				name: s.displayName ?? s.name ?? s.slug,
				description: s.summary ?? s.description ?? "",
				source: "clawhub",
				installs: s.stats?.installs ?? s.installs,
				trust: "community"
			}));
		} catch {
			return [];
		}
	},
	async fetch(id, src) {
		const slug = id.replace(/^clawhub\//, "");
		const version = (await httpGet(`${src.baseUrl}/skills/${encodeURIComponent(slug)}`)).latestVersion ?? "latest";
		const ver = await httpGet(`${src.baseUrl}/skills/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}`);
		if (ver.files?.length) {
			const md = ver.files.find((f) => f.path === "SKILL.md")?.content;
			if (md) return {
				files: [{
					path: "SKILL.md",
					contents: md
				}],
				source: "clawhub"
			};
		}
		if (ver.content) return {
			files: [{
				path: "SKILL.md",
				contents: ver.content
			}],
			source: "clawhub"
		};
		throw new Error(`could not resolve SKILL.md for clawhub/${slug}`);
	}
};
//#endregion
export { clawhubAdapter };
