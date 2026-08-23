//#region src/services/skills/sources/lobehub.ts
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
function convertToSkillMd(agent) {
	const name = agent.meta?.title ?? agent.identifier;
	const description = agent.meta?.description ?? "";
	const tags = (agent.meta?.tags ?? []).join(", ");
	const body = agent.config?.systemRole ?? agent.systemRole ?? "";
	return `---\nname: ${name}\ndescription: ${description}\n${tags ? `tags: [${tags}]\n` : ""}---\n\n${body}`;
}
const lobehubAdapter = {
	async search(src, q) {
		const query = q.trim().toLowerCase();
		if (query.length < 2) return [];
		try {
			return ((await httpGet(`${src.baseUrl}/index.json`)).agents ?? []).filter((e) => {
				return `${e.meta?.title ?? ""} ${e.meta?.description ?? ""} ${e.identifier}`.toLowerCase().includes(query);
			}).map((e) => ({
				id: `lobehub/${e.identifier}`,
				identifier: `lobehub/${e.identifier}`,
				registryId: src.id,
				name: e.meta?.title ?? e.identifier,
				description: e.meta?.description,
				source: "lobehub",
				trust: "community"
			}));
		} catch {
			return [];
		}
	},
	async fetch(id) {
		return {
			files: [{
				path: "SKILL.md",
				contents: convertToSkillMd(await httpGet(`https://chat-agents.lobehub.com/${id.replace(/^lobehub\//, "")}.json`))
			}],
			source: "lobehub"
		};
	}
};
//#endregion
export { lobehubAdapter };
