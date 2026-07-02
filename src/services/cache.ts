// Mtime-keyed in-memory cache for read-heavy route handlers.
//
// Every cached value is keyed off the on-disk files the loader read.
// When a request comes in we stat the file(s); if their mtimes match
// the cached entry we return the cached value without re-running the
// loader. Mtime changed → call loader → overwrite the entry.
//
// Used by hot path endpoints (sessions list, usage aggregate, tools,
// mcp, skills, personas) so the renderer can poll freely without
// re-walking SQLite, re-parsing JSON, or re-running the message
// normaliser. LRU-bounded to keep memory steady.

import { stat } from "fs/promises";

interface Entry<T> {
  mtimes: number[];
  value: T;
}

const MAX_ENTRIES = 256;
const cache = new Map<string, Entry<unknown>>();

/** Stat multiple paths in parallel; missing files contribute mtime 0. */
async function mtimesOf(files: readonly string[]): Promise<number[]> {
  return Promise.all(files.map(async (f) => {
    try { return (await stat(f)).mtimeMs; } catch { return 0; }
  }));
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function touch<T>(key: string, entry: Entry<T>): void {
  // LRU bump: re-insert to move to end of insertion order.
  cache.delete(key);
  cache.set(key, entry);
}

function evictIfNeeded(): void {
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Cached loader keyed off a single file's mtime. Miss → call loader,
 *  cache the resolved value (rejections are NOT cached so a transient
 *  failure doesn't poison subsequent reads). */
export async function cachedJson<T>(key: string, file: string, loader: () => Promise<T>): Promise<T> {
  const mtimes = await mtimesOf([file]);
  const mt = mtimes[0];
  const existing = cache.get(key) as Entry<T> | undefined;
  if (existing && existing.mtimes[0] === mt && mt > 0) {
    touch(key, existing);
    return existing.value;
  }
  const value = await loader();
  cache.set(key, { mtimes, value });
  evictIfNeeded();
  return value;
}

/** Cached loader keyed off an arbitrary list of file mtimes. All files
 *  must be unchanged since the last successful load for a cache hit.
 *  Use when the loader reads more than one file (e.g. usage aggregate
 *  walks every session's checkpoints.db). */
export async function cachedByMtimes<T>(key: string, files: readonly string[], loader: () => Promise<T>): Promise<T> {
  const mtimes = await mtimesOf(files);
  const existing = cache.get(key) as Entry<T> | undefined;
  // Treat all-zero as "no files yet exist" — always reload, never
  // cache the empty result so the first write can land.
  const allZero = mtimes.every((m) => m === 0);
  if (!allZero && existing && arraysEqual(existing.mtimes, mtimes)) {
    touch(key, existing);
    return existing.value;
  }
  const value = await loader();
  cache.set(key, { mtimes, value });
  evictIfNeeded();
  return value;
}

/** Like `cachedByMtimes` but caches the JSON-stringified form so the
 *  route can `c.body(str, …)` and skip Hono's per-response
 *  `JSON.stringify` (5-20 ms on a 100 KB usage aggregate). The loader
 *  returns the structured payload exactly once on miss; the cached
 *  value is the serialised string. */
export async function cachedJsonString(key: string, files: readonly string[], loader: () => Promise<unknown>): Promise<string> {
  return cachedByMtimes(key, files, async () => JSON.stringify(await loader()));
}

/** Drop a key from the cache. Use after programmatic writes so the
 *  next read re-loads from disk instead of waiting for the mtime
 *  check to trip. The mtime check is sufficient in most cases; this
 *  is the fast-path bypass. */
export function invalidate(key: string): void {
  cache.delete(key);
}

/** Test/admin: drop everything. */
export function clearCache(): void {
  cache.clear();
}