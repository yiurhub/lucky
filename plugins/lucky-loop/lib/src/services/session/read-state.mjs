const POST_COMPACT_MAX_TOKENS_PER_FILE = 5e3;
const POST_COMPACT_TOKEN_BUDGET = 5e4;
/** Memory / skills / knowledge files that should NEVER be restored from
*  fast-resume — they're either part of the system prompt (memory/knowledge)
*  or already re-attached on every turn (skills). CC parity: `MEMORY_TYPE_VALUES`
*  in utils/memory/types.ts. */
const EXCLUDED_PREFIXES = [
	"~/.lucky/knowledge/",
	"~/.lucky/workspaces/",
	"~/.lucky/memory/",
	"~/.lucky/personas/"
];
const cache = /* @__PURE__ */ new Map();
/** True if `path` lives under one of the excluded prefixes (memory /
*  knowledge / skills / personas). Mirrors CC's `shouldExcludeFromPostCompactRestore`
*  (compact.ts:1674). Path is matched as-given; callers should resolve
*  relative paths to absolute first (the read tool already does this). */
function shouldExcludeFromPostCompactRestore(path) {
	for (const prefix of EXCLUDED_PREFIXES) if (path.startsWith(prefix)) return true;
	return false;
}
/** Pick the top N most-recently accessed files for `sid`, filtering out paths
*  the caller says are excluded (already preserved in tail, or part of the
*  system prompt). Returns PATH ONLY — caller re-reads from disk. CC parity:
*  `createPostCompactFileAttachments` filter + sort + slice. */
function pickFastResumePaths(sid, preservedPaths, max = 5) {
	const m = cache.get(sid);
	if (!m) return [];
	return [...m.entries()].filter(([p]) => !preservedPaths.has(p) && !shouldExcludeFromPostCompactRestore(p)).sort((a, b) => b[1].timestamp - a[1].timestamp).slice(0, max).map(([path]) => path);
}
//#endregion
export { POST_COMPACT_MAX_TOKENS_PER_FILE, POST_COMPACT_TOKEN_BUDGET, pickFastResumePaths, shouldExcludeFromPostCompactRestore };
