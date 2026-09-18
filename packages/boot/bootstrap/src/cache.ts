// Per-key mtime-keyed cache. Stat the files; if their mtimes match
// the cached entry, return it without re-running the loader.

import { stat } from 'fs/promises';
import { LRUCache } from 'lru-cache';
import { arraysEqual } from '@lucky/util-core/token/compare.js';

interface Entry<T> {
  mtimes: number[];
  value: T;
}

/** Upper bound on how long any entry stays valid. mtime is the *fast*
 *  invalidation signal (sub-100ms when a keyed file changes), but it has
 *  blind spots: a directory's mtime doesn't move when a file inside is
 *  rewritten in place, SQLite's main .db mtime can no-op on an empty WAL
 *  checkpoint, and cross-process write timing can race. Without a floor a
 *  single missed mtime freezes an entry forever — the "real-time data only
 *  loads once" symptom. The TTL guarantees freshness reasserts within ~2s
 *  no matter what the mtime signal missed; rapid polling (< 2s) still hits
 *  the cache, so the sub-second read path is preserved. */
const MAX_AGE_MS = 2_000;

const cache = new LRUCache<string, Entry<unknown>>({ max: 256, ttl: MAX_AGE_MS });

async function mtimesOf(files: readonly string[]): Promise<number[]> {
  return Promise.all(
    files.map(async (f) => {
      try {
        return (await stat(f)).mtimeMs;
      } catch {
        return 0;
      }
    })
  );
}

export async function cachedByMtimes<T>(
  key: string,
  files: readonly string[],
  loader: () => T | Promise<T>
): Promise<T> {
  const mtimes = await mtimesOf(files);
  const existing = cache.get(key) as Entry<T> | undefined;
  // Treat all-zero as "no files yet exist" — always reload so the first
  // write can land.
  const allZero = mtimes.every((m) => m === 0);
  if (!allZero && existing && arraysEqual(existing.mtimes, mtimes)) return existing.value;
  const value = await loader();
  cache.set(key, { mtimes, value });
  return value;
}

/** Single-file shorthand. */
export function cachedJson<T>(key: string, file: string, loader: () => T | Promise<T>): Promise<T> {
  return cachedByMtimes(key, [file], loader);
}

/** Caches the serialised string so the route can `c.body(str, …)` and
 *  skip Hono's per-response `JSON.stringify`. */
export async function cachedJsonString(
  key: string,
  files: readonly string[],
  loader: () => unknown | Promise<unknown>
): Promise<string> {
  return cachedByMtimes(key, files, async () => JSON.stringify(await loader()));
}

export function invalidate(key: string): void {
  cache.delete(key);
}

export function clearCache(): void {
  cache.clear();
}
