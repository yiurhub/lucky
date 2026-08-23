import { arraysEqual } from "../../utils/token/compare.mjs";
import { stat } from "fs/promises";
import { LRUCache } from "lru-cache";
//#region src/services/bootstrap/cache.ts
const cache = new LRUCache({
	max: 256,
	ttl: 2e3
});
async function mtimesOf(files) {
	return Promise.all(files.map(async (f) => {
		try {
			return (await stat(f)).mtimeMs;
		} catch {
			return 0;
		}
	}));
}
async function cachedByMtimes(key, files, loader) {
	const mtimes = await mtimesOf(files);
	const existing = cache.get(key);
	if (!mtimes.every((m) => m === 0) && existing && arraysEqual(existing.mtimes, mtimes)) return existing.value;
	const value = await loader();
	cache.set(key, {
		mtimes,
		value
	});
	return value;
}
function invalidate(key) {
	cache.delete(key);
}
//#endregion
export { cachedByMtimes, invalidate };
