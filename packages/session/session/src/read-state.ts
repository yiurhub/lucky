import { homedir } from 'node:os'
import { join, sep } from 'node:path'

/** Per-session fast-resume path tracker for compaction. CC parity
 *  (`createPostCompactFileAttachments`, services/compact/compact.ts:1415).
 *
 *  CC keeps a `Record<path, { content, timestamp }>` and uses the cache BOTH
 *  to pick which files to restore AND as the source of the restored content.
 *  Lucky diverges on the second half — the cache holds only paths + timestamps,
 *  and the caller re-reads each path from disk via `readFile()`. Why: disk is
 *  the source of truth after Write/Edit (a stale cached "before" is worse than
 *  nothing), and the `readFile` service already enforces the per-file 5K token
 *  cap the same way the read tool does. CC's approach is sound for its single-
 *  process editor model; Lucky's tool pipeline has its own re-read path. */

export const POST_COMPACT_MAX_FILES_TO_RESTORE = 5
export const POST_COMPACT_MAX_TOKENS_PER_FILE = 5_000
export const POST_COMPACT_TOKEN_BUDGET = 50_000

/** Knowledge / skills / persona files that should NEVER be restored from
 *  fast-resume — they're either part of the system prompt (knowledge/persona)
 *  or already re-attached on every turn (skills). CC parity: `MEMORY_TYPE_VALUES`
 *  in utils/memory/types.ts. */
const EXCLUDED_PREFIXES = [
  join(homedir(), '.lucky', 'knowledge') + sep,
  join(homedir(), '.lucky', 'skills') + sep,
  join(homedir(), '.lucky', 'characters') + sep,
]
const MAX_CACHED_SESSIONS = 64

type Entry = { timestamp: number }
const cache = new Map<string, Map<string, Entry>>()

function getSession(sid: string): Map<string, Entry> {
  let m = cache.get(sid)
  if (!m) {
    if (cache.size >= MAX_CACHED_SESSIONS) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    m = new Map()
    cache.set(sid, m)
  }
  return m
}

/** Record a file access (read OR write OR edit). The path is eligible for
 *  fast-resume after the next compaction. Caller does the actual read; this
 *  module only tracks recency. */
export function recordAccess(sid: string, path: string): void {
  if (!path) return
  getSession(sid).set(path, { timestamp: Date.now() })
}

/** Drop the cache for a session — session reset / delete. */
export function clearReads(sid: string): void {
  cache.delete(sid)
}

/** True if `path` lives under one of the excluded prefixes (memory /
 *  knowledge / skills / personas). Mirrors CC's `shouldExcludeFromPostCompactRestore`
 *  (compact.ts:1674). Path is matched as-given; callers should resolve
 *  relative paths to absolute first (the read tool already does this). */
export function shouldExcludeFromPostCompactRestore(path: string): boolean {
  const normalized = path.replace(/\\/g, '/')
  for (const prefix of EXCLUDED_PREFIXES) {
    const normalizedPrefix = prefix.replace(/\\/g, '/')
    if (normalized.startsWith(normalizedPrefix)) return true
  }
  return false
}

/** Walk `messages` and collect every file path that
 *  appears as a read tool call's `file_path` argument. Used by the caller to
 *  dedupe vs preserved tail — already-visible reads are skipped. CC parity:
 *  `collectReadToolFilePaths` (compact.ts:1610). */
export function collectReadToolFilePaths(
  messages: Array<{ tool_calls?: Array<{ args?: { file_path?: string } }> }>,
): Set<string> {
  const paths = new Set<string>()
  for (const m of messages) {
    const tcs = m.tool_calls ?? []
    for (const tc of tcs) {
      const p = tc.args?.file_path
      if (typeof p === 'string' && p) paths.add(p)
    }
  }
  return paths
}

/** Pick the top N most-recently accessed files for `sid`, filtering out paths
 *  the caller says are excluded (already preserved in tail, or part of the
 *  system prompt). Returns PATH ONLY — caller re-reads from disk. CC parity:
 *  `createPostCompactFileAttachments` filter + sort + slice. */
export function pickFastResumePaths(
  sid: string,
  preservedPaths: Set<string>,
  max = POST_COMPACT_MAX_FILES_TO_RESTORE,
): string[] {
  const m = cache.get(sid)
  if (!m) return []
  return [...m.entries()]
    .filter(([p]) => !preservedPaths.has(p) && !shouldExcludeFromPostCompactRestore(p))
    .sort((a, b) => b[1].timestamp - a[1].timestamp)
    .slice(0, max)
    .map(([path]) => path)
}
