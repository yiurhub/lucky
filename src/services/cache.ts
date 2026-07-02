// Per-key mtime-keyed cache. Stat the files; if their mtimes match
// the cached entry, return it without re-running the loader.

import { stat } from "fs/promises";
import { LRUCache } from "lru-cache";

interface Entry<T> {
  mtimes: number[];
  value: T;
}

const cache = new LRUCache<string, Entry<unknown>>({ max: 256 });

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

export async function cachedByMtimes<T>(key: string, files: readonly string[], loader: () => Promise<T>): Promise<T> {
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
export function cachedJson<T>(key: string, file: string, loader: () => Promise<T>): Promise<T> {
  return cachedByMtimes(key, [file], loader);
}

/** Caches the serialised string so the route can `c.body(str, …)` and
 *  skip Hono's per-response `JSON.stringify`. */
export async function cachedJsonString(key: string, files: readonly string[], loader: () => Promise<unknown>): Promise<string> {
  return cachedByMtimes(key, files, async () => JSON.stringify(await loader()));
}

export function invalidate(key: string): void {
  cache.delete(key);
}

export function clearCache(): void {
  cache.clear();
}
