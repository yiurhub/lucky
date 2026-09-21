// Per-key mtime-keyed cache. Stat the files; if their mtimes match
// the cached entry, return it without re-running the loader.

import { stat } from 'fs/promises'
import { LRUCache } from 'lru-cache'
import { arraysEqual } from '@lucky/util-core/token/compare.js'

interface Entry<T> {
  mtimes: number[]
  value: T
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
const MAX_AGE_MS = 2_000

const cache = new LRUCache<string, Entry<unknown>>({ max: 256, ttl: MAX_AGE_MS })

async function mtimesOf(files: readonly string[]): Promise<number[]> {
  return Promise.all(
    files.map(async (f) => {
      try {
        return (await stat(f)).mtimeMs
      } catch {
        return 0
      }
    }),
  )
}

export async function cachedByMtimes<T>(
  key: string,
  files: readonly string[],
  loader: () => T | Promise<T>,
): Promise<T> {
  const mtimes = await mtimesOf(files)
  const existing = cache.get(key) as Entry<T> | undefined
  // Treat all-zero as "no files yet exist" — always reload so the first
  // write can land.
  const allZero = mtimes.every(m => m === 0)
  if (!allZero && existing && arraysEqual(existing.mtimes, mtimes)) return existing.value
  const value = await loader()
  cache.set(key, { mtimes, value })
  return value
}

/** Single-file shorthand. */
export function cachedJson<T>(key: string, file: string, loader: () => T | Promise<T>): Promise<T> {
  return cachedByMtimes(key, [file], loader)
}

/** For a key that carries its own change signal — a dsh log revision, a
 *  version stamp — so the entry is valid exactly as long as the key is asked
 *  for, and no mtime can be missed. The wall-clock TTL above exists to rescue
 *  mtime-keyed entries whose signal went quiet; applied to a version-keyed
 *  entry it is pure cost, since a keyed read that nothing has changed would
 *  re-fold the same transcript. */
export async function cachedByKey<T>(key: string, loader: () => T | Promise<T>): Promise<T> {
  const existing = cache.get(key) as Entry<T> | undefined
  if (existing) return existing.value
  const value = await loader()
  cache.set(key, { mtimes: [], value }, { ttl: 0 })
  return value
}

/** Caches the serialised string so the route can `c.body(str, …)` and
 *  skip Hono's per-response `JSON.stringify`. */
export async function cachedJsonString(
  key: string,
  files: readonly string[],
  loader: () => unknown,
): Promise<string> {
  return cachedByMtimes(key, files, async () => JSON.stringify(await loader()))
}

/** Drop every entry whose key starts with `key`.
 *
 *  Handlers build their keys by APPENDING a change signal to a constant
 *  (`${LIST_KEY}:${version()}:${default()}`), so an exact-match delete against
 *  that constant removes nothing — the handler then keeps serving a body its
 *  inputs have moved past, which reads as "I clicked it and nothing changed".
 *  Pass a full key to drop exactly one entry; pass a stem to drop its family. */
export function invalidate(key: string): void {
  for (const k of cache.keys()) {
    if (k === key || k.startsWith(`${key}:`)) cache.delete(k)
  }
}

export function clearCache(): void {
  cache.clear()
}
