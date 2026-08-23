//#region src/services/skills/sources/well-known.ts
const TIMEOUT_MS = 3e4;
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
/** Extract a well-known base URL from a query string.  Returns null when
*  the query doesn't look like a URL (so the search can no-op gracefully). */
function extractBaseUrl(q) {
	try {
		const url = new URL(q.trim());
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		return `${url.protocol}//${url.host}`;
	} catch {
		return null;
	}
}
const wellKnownAdapter = {
	async search(src, q) {
		const base = extractBaseUrl(q);
		if (!base) return [];
		try {
			return ((await httpGet(`${base}/.well-known/skills/index.json`)).skills ?? []).map((s) => ({
				id: `well-known:${base}/${s.name}`,
				identifier: `well-known:${base}/${s.name}`,
				registryId: src.id,
				name: s.name,
				description: s.description,
				source: base,
				trust: "community"
			}));
		} catch {
			return [];
		}
	},
	async fetch(id, src) {
		const withoutPrefix = id.replace(/^well-known:/, "");
		const slash = withoutPrefix.indexOf("/");
		if (slash < 0) throw new Error(`invalid well-known id "${id}"`);
		const base = withoutPrefix.slice(0, slash);
		const name = withoutPrefix.slice(slash + 1);
		const entry = ((await httpGet(`${base}/.well-known/skills/index.json`)).skills ?? []).find((s) => s.name === name);
		if (!entry) throw new Error(`skill "${name}" not found in well-known index at ${base}`);
		const filesToFetch = entry.files ?? ["SKILL.md"];
		const files = [];
		for (const relPath of filesToFetch) {
			const fileUrl = entry.url ? `${entry.url}/${relPath}` : `${base}/.well-known/skills/${name}/${relPath}`;
			const c = new AbortController();
			const t = setTimeout(() => c.abort(), TIMEOUT_MS);
			try {
				const res = await fetch(fileUrl, { signal: c.signal });
				if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath}`);
				files.push({
					path: relPath,
					contents: await res.text()
				});
			} finally {
				clearTimeout(t);
			}
		}
		if (files.length === 0) throw new Error(`no files fetched for "${name}"`);
		return {
			files,
			source: base
		};
	}
};
//#endregion
export { wellKnownAdapter };
