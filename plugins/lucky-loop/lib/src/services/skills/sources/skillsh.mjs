import { downloadHub, searchHub } from "../skill.mjs";
//#region src/services/skills/sources/skillsh.ts
const skillshAdapter = {
	async search(src, q) {
		return (await searchHub(q, src.baseUrl)).map((s) => ({
			id: s.id,
			identifier: s.id,
			registryId: src.id,
			name: s.name,
			source: s.source,
			installs: s.installs,
			trust: "community"
		}));
	},
	async fetch(id, src) {
		const files = await downloadHub(id, src.baseUrl);
		if (files.length === 0) throw new Error(`hub returned no files for "${id}"`);
		return {
			files,
			source: id.split("/").slice(0, 2).join("/")
		};
	}
};
//#endregion
export { skillshAdapter };
