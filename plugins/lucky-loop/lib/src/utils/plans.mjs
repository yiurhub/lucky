import { getLuckyDir } from "../config/defaults.mjs";
import { init_config } from "../config/index.mjs";
import "../agents/core/state.mjs";
import { join } from "path";
import { existsSync } from "fs";
import { randomBytes } from "crypto";
import { readFile } from "fs/promises";
//#region src/utils/plans.ts
/** Plan-file storage — 1:1 port of Claude Code `src/utils/plans.ts`.
*  Each session gets one plan file under `~/.lucky/plan/<slug>.md`, where the
*  slug is a random word-slug generated lazily on first access and cached for
*  the session. The model writes the plan to this file with the `write` tool
*  (the only write allowed in plan mode), then calls `exit_plan_mode` which
*  reads it back from disk for approval. `~/.lucky/plan` (not session-scoped,
*  not memory) is the lucky equivalent of CC's `~/.claude/plans/`. */
init_config();
const MAX_SLUG_RETRIES = 10;
const slugCache = /* @__PURE__ */ new Map();
/** Directory holding all plan files. CC default is `~/.claude/plans`; lucky
*  uses `~/.lucky/plan`. Parent dirs are created by the write tool's
*  filesystem layer (mkdir -p), so this only computes the path. */
function getPlansDirectory() {
	return join(getLuckyDir(), "plan");
}
const ADJECTIVES = [
	"abundant",
	"ancient",
	"bright",
	"calm",
	"cheerful",
	"clever",
	"cozy",
	"curious",
	"dapper",
	"dazzling",
	"deep",
	"delightful",
	"eager",
	"elegant",
	"enchanted",
	"fancy",
	"fluffy",
	"gentle",
	"gleaming",
	"golden",
	"graceful",
	"happy",
	"hidden",
	"humble",
	"jolly",
	"joyful",
	"keen",
	"kind",
	"lively",
	"lovely",
	"lucky",
	"luminous",
	"magical",
	"majestic",
	"mellow",
	"merry",
	"mighty",
	"misty",
	"noble",
	"peaceful",
	"playful",
	"polished",
	"precious",
	"proud",
	"quiet",
	"quirky",
	"radiant",
	"rosy",
	"serene",
	"shiny",
	"silent",
	"silver",
	"swift",
	"tranquil",
	"vibrant",
	"warm",
	"wise",
	"zesty"
];
const VERBS = [
	"bounce",
	"build",
	"catch",
	"chase",
	"climb",
	"craft",
	"dance",
	"dash",
	"dive",
	"drift",
	"float",
	"fly",
	"forge",
	"gallop",
	"gather",
	"glide",
	"grow",
	"hop",
	"hunt",
	"leap",
	"morph",
	"nest",
	"paint",
	"plait",
	"prance",
	"race",
	"roam",
	"roll",
	"run",
	"shape",
	"shift",
	"skip",
	"soar",
	"spin",
	"sprout",
	"spring",
	"stack",
	"swim",
	"swing",
	"trail",
	"weave"
];
const NOUNS = [
	"anchor",
	"apple",
	"arrow",
	"aurora",
	"badger",
	"bamboo",
	"beacon",
	"beam",
	"birch",
	"blossom",
	"bluebell",
	"bobcat",
	"branch",
	"breeze",
	"brook",
	"cabin",
	"cactus",
	"canyon",
	"cedar",
	"cliff",
	"clover",
	"comet",
	"coral",
	"cosmo",
	"cricket",
	"daisy",
	"dandelion",
	"delta",
	"dune",
	"ember",
	"falcon",
	"feather",
	"fern",
	"fjord",
	"foxglove",
	"glade",
	"granite",
	"harbor",
	"havart",
	"heron",
	"hollow",
	"ivy",
	"juniper",
	"kestrel",
	"lagoon",
	"lantern",
	"laurel",
	"lighthouse",
	"lily",
	"mango",
	"maple",
	"marigold",
	"meadow",
	"meteor",
	"minnow",
	"mistletoe",
	"moss",
	"mountain",
	"narwhal",
	"nebula",
	"newt",
	"oak",
	"opal",
	"otter",
	"panda",
	"pebble",
	"petal",
	"pine",
	"pixel",
	"quartz",
	"quill",
	"rabbit",
	"ravine",
	"reef",
	"ridge",
	"river",
	"robin",
	"sable",
	"sapphire",
	"shadow",
	"willow"
];
function randomInt(max) {
	return randomBytes(4).readUInt32BE(0) % max;
}
function pickRandom(array) {
	return array[randomInt(array.length)];
}
/** Generate a fresh adjective-verb-noun slug (CC `generateWordSlug`). */
function generateWordSlug() {
	return `${pickRandom(ADJECTIVES)}-${pickRandom(VERBS)}-${pickRandom(NOUNS)}`;
}
/** Get or lazily generate the word slug for a session. Cached per session; if
*  a file with the generated slug already exists, retries up to
*  MAX_SLUG_RETRIES to find a non-conflicting name (CC parity). */
function getPlanSlug(sessionId) {
	const id = sessionId ?? "main";
	let slug = slugCache.get(id);
	if (!slug) {
		const dir = getPlansDirectory();
		for (let i = 0; i < MAX_SLUG_RETRIES; i++) {
			slug = generateWordSlug();
			if (!existsSync(join(dir, `${slug}.md`))) break;
		}
		slugCache.set(id, slug);
	}
	return slug;
}
/** File path for a session's plan. Main conversation: `<slug>.md`; subagent:
*  `<slug>-agent-<agentId>.md` (CC parity). `sessionId` is required because
*  lucky runs concurrent sessions (no global current-session like CC's
*  `getSessionId()`); the slug is cached per session. */
function getPlanFilePath(sessionId, agentId) {
	const slug = getPlanSlug(sessionId);
	if (!agentId) return join(getPlansDirectory(), `${slug}.md`);
	return join(getPlansDirectory(), `${slug}-agent-${agentId}.md`);
}
/** Read a session's plan content, or `null` if no plan file exists yet (CC
*  `getPlan`). Async — runs in tool bodies / command handlers, not routes. */
async function getPlan(sessionId, agentId) {
	try {
		return await readFile(getPlanFilePath(sessionId, agentId), "utf-8");
	} catch {
		return null;
	}
}
//#endregion
export { generateWordSlug, getPlan, getPlanFilePath, getPlanSlug, getPlansDirectory };
