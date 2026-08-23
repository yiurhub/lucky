import { getLuckyDir } from "../../config/defaults.mjs";
import { init_config } from "../../config/index.mjs";
import logger, { init_logger } from "../../utils/logger.mjs";
import { sourceBaseUrl } from "../registries.mjs";
import { access, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseSkillContent, toPrompt } from "@mcp-b/agent-skills";
//#region src/services/skills/skill.ts
/**
* Skill hub, installation, and prompt-loading service.
*
* Skills live in `<SKILLS_DIR>/<name>/SKILL.md`. They are discovered and
* downloaded through the **skills.sh hub** — `https://skills.sh/api/...`
* — which is the open registry the Vercel Labs `skills` CLI is built on.
* Two endpoints cover everything we need:
*
*   - `GET /api/search?q=...`     → list of `{ id, name, source, installs }`
*   - `GET /api/download/<owner>/<repo>/<slug>`
*                                → `{ files: [{ path, contents }] }`
*
* No tarballs, no git, no GitHub API tokens. The hub returns the raw
* file contents straight as JSON, so install is just `for (file) write`.
*
* The heavy lifting on the resulting SKILL.md (parse / validate /
* prompt rendering) is delegated to `@mcp-b/agent-skills` — same
* library the rest of the agent context uses.
*/
init_config();
init_logger();
const log = logger("skill");
/** Canonical user-installed skills root - the only root the hub
*  install/uninstall path touches. */
const USER_SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");
const SKILLS_DIR = USER_SKILLS_DIR;
const SKILL_STATE_FILE = join(getLuckyDir(), "skills.json");
const TIMEOUT_MS = 3e4;
async function readSkillState() {
	try {
		const parsed = JSON.parse(await readFile(SKILL_STATE_FILE, "utf-8"));
		return { disabled: Array.isArray(parsed.disabled) ? parsed.disabled : [] };
	} catch {
		return { disabled: [] };
	}
}
async function getDisabled() {
	return new Set((await readSkillState()).disabled);
}
async function hubGet(path, baseUrl) {
	const c = new AbortController();
	const t = setTimeout(() => c.abort(), TIMEOUT_MS);
	try {
		const res = await fetch(`${baseUrl}${path}`, { signal: c.signal });
		if (!res.ok) throw new Error(`hub HTTP ${res.status} ${res.statusText}`);
		return await res.json();
	} finally {
		clearTimeout(t);
	}
}
/** Search a skills.sh-compatible registry. The hub returns matches ranked by
*  installs; empty query is a no-op (hub rejects it anyway). `baseUrl` defaults
*  to the configured skills.sh source. Multi-source aggregation lives in
*  @/services/registry.ts; this is the single-hub primitive. */
async function searchHub(query, baseUrl) {
	if (query.trim().length < 2) return [];
	const url = baseUrl ?? await sourceBaseUrl("skills.sh");
	return (await hubGet(`/api/search?q=${encodeURIComponent(query.trim())}`, url)).skills ?? [];
}
/** Resolve a hub id `owner/repo/slug` into its files. Throws on network
*  or HTTP failure so the caller can decide whether to surface the error. */
async function downloadHub(id, baseUrl) {
	const parts = id.split("/");
	if (parts.length !== 3) throw new Error(`invalid hub id "${id}" (expected owner/repo/slug)`);
	const [owner, repo, slug] = parts;
	const url = baseUrl ?? await sourceBaseUrl("skills.sh");
	return (await hubGet(`/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`, url)).files ?? [];
}
async function ensureDir(p) {
	await mkdir(p, { recursive: true });
}
async function pathExists(p) {
	try {
		await access(p);
		return true;
	} catch {
		return false;
	}
}
const metadataFile = (skillDir) => join(skillDir, ".skill-source.json");
async function readSourceMeta(skillDir) {
	try {
		return JSON.parse(await readFile(metadataFile(skillDir), "utf-8"));
	} catch {
		return { source: "local" };
	}
}
const skillRoots = [{
	origin: "user",
	dir: USER_SKILLS_DIR
}];
/** First non-empty, non-heading markdown line — the fallback description when
*  frontmatter omits one (CC loadSkillsDir tolerance: a valid skill without a
*  description shouldn't be silently dropped). */
function firstMarkdownLine(md) {
	return (md.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "").slice(0, 120);
}
/** Lenient SKILL.md parse — CC `loadSkillsDir` tolerance. `parseSkillContent`
*  throws on missing name/description or malformed frontmatter; a strict
*  failure must not drop a legitimate skill. Falls back: name from the dir
*  name, description from the first markdown line, manual frontmatter strip. */
function parseSkillLenient(content, fallbackName) {
	try {
		const { properties, body } = parseSkillContent(content);
		return {
			name: properties.name?.trim() ? properties.name : fallbackName,
			description: properties.description?.trim() ? properties.description : firstMarkdownLine(body),
			body
		};
	} catch {
		const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
		const body = m ? m[2] : content;
		return {
			name: fallbackName,
			description: firstMarkdownLine(body),
			body
		};
	}
}
/** Parse one SKILL.md into an InstalledSkill tagged with its origin. Shared by
*  the root-level and per-child scan paths of {@link list}. */
async function parseOne(skillDir, skillMd, origin, fallbackName) {
	try {
		const { name, description, body } = parseSkillLenient(await readFile(skillMd, "utf-8"), fallbackName);
		const meta = await readSourceMeta(skillDir);
		let installedAt = meta.installedAt ?? 0;
		if (!installedAt) try {
			installedAt = (await stat(skillDir)).mtimeMs;
		} catch {}
		return {
			name,
			description,
			source: meta.source,
			origin,
			path: skillDir,
			installedAt,
			properties: {
				name,
				description
			},
			body
		};
	} catch (e) {
		log.warn({
			skill: fallbackName,
			err: e?.message
		}, "installed parse failed");
		return null;
	}
}
/** Every skill across all registered roots. A root may carry a root-level
*  SKILL.md and/or `<child>/SKILL.md` entries; both shapes are scanned.
*  Name collisions resolve to the earliest root, so user skills always win. */
async function list() {
	await ensureDir(SKILLS_DIR);
	const collected = [];
	for (const root of skillRoots) {
		if (!await pathExists(root.dir)) continue;
		const rootMd = join(root.dir, "SKILL.md");
		if (await pathExists(rootMd)) {
			const s = await parseOne(root.dir, rootMd, root.origin, root.origin.split(":")[1] ?? root.origin);
			if (s) collected.push(s);
		}
		const entries = await readdir(root.dir, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const childMd = join(root.dir, entry.name, "SKILL.md");
			if (!await pathExists(childMd)) continue;
			const s = await parseOne(join(root.dir, entry.name), childMd, root.origin, entry.name);
			if (s) collected.push(s);
		}
	}
	const seen = /* @__PURE__ */ new Map();
	for (const s of collected) if (!seen.has(s.name)) seen.set(s.name, s);
	return [...seen.values()];
}
/** Hermes skill-listing budget parity — the available-skills block in the
*  system prompt is capped to ~1% of a 200k context (≈ 8k chars at 4
*  chars/token). A listing past the budget is truncated so it can't crowd out
*  the conversation; the per-skill body still loads in full via the skill
*  tool. */
const SKILL_LISTING_BUDGET_CHARS = 8e3;
async function loadAll() {
	const disabled = await getDisabled();
	const skills = (await list()).filter((s) => !disabled.has(s.name));
	if (skills.length === 0) return "";
	const items = await Promise.all(skills.map(async (s) => ({
		content: await readFile(join(s.path, "SKILL.md"), "utf-8"),
		location: s.origin === "user" ? join("skills", s.name, "SKILL.md") : `${s.origin}/${s.name}/SKILL.md`
	})));
	const raw = toPrompt(items);
	if (raw.length <= SKILL_LISTING_BUDGET_CHARS) return raw;
	return `${raw.slice(0, SKILL_LISTING_BUDGET_CHARS)}\n…[skill listing truncated to fit the context budget — use the skill tool to load a specific skill in full]`;
}
//#endregion
export { USER_SKILLS_DIR, downloadHub, getDisabled, list, loadAll, searchHub };
