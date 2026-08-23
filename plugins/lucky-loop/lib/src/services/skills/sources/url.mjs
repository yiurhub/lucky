import { referencedSupportPaths } from "./support-files.mjs";
//#region src/services/skills/sources/url.ts
const TIMEOUT_MS = 3e4;
const MAX_REDIRECTS = 5;
async function guardedFetch(url, maxRedirects = MAX_REDIRECTS) {
	let current = url;
	for (let i = 0; i <= maxRedirects; i++) {
		const c = new AbortController();
		const t = setTimeout(() => c.abort(), TIMEOUT_MS);
		try {
			const res = await fetch(current, {
				signal: c.signal,
				redirect: "manual"
			});
			clearTimeout(t);
			if (res.status >= 300 && res.status < 400) {
				const loc = res.headers.get("location");
				if (!loc) throw new Error("redirect with no Location header");
				current = new URL(loc, current).href;
				continue;
			}
			return res;
		} catch (e) {
			clearTimeout(t);
			throw e;
		}
	}
	throw new Error(`too many redirects (max ${MAX_REDIRECTS})`);
}
const urlAdapter = {
	async search() {
		return [];
	},
	async fetch(id) {
		const url = id;
		let parsed;
		try {
			parsed = new URL(url);
		} catch {
			throw new Error(`invalid URL "${url}"`);
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`unsupported protocol: ${parsed.protocol}`);
		const res = await guardedFetch(url);
		if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
		const skillMd = await res.text();
		skillMd.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? parsed.pathname.split("/").pop()?.replace(/\.md$/, "");
		const files = [{
			path: "SKILL.md",
			contents: skillMd
		}];
		const refs = referencedSupportPaths(skillMd);
		if (refs) {
			const baseDir = parsed.pathname.replace(/\/[^/]*$/, "/");
			for (const relPath of refs) {
				const fileUrl = `${parsed.protocol}//${parsed.host}${baseDir}${relPath}`;
				if (new URL(fileUrl).host !== parsed.host) continue;
				try {
					const fr = await guardedFetch(fileUrl);
					if (fr.ok) files.push({
						path: relPath,
						contents: await fr.text()
					});
				} catch {}
			}
		}
		return {
			files,
			source: `${parsed.host}`
		};
	}
};
//#endregion
export { urlAdapter };
