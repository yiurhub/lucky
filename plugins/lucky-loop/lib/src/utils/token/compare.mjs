//#region src/utils/token/compare.ts
/** Element-wise comparison of two number arrays. Faster than `JSON.stringify`
*  on hot paths and clearer than `Array#every` because it bails on the
*  first length mismatch (paths where one is a prefix of the other).
*  Extracted from src/services/cache.ts so callers like the mtime cache
*  and any future LRU/Diff consumers share one tested primitive. */
function arraysEqual(a, b) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
//#endregion
export { arraysEqual };
