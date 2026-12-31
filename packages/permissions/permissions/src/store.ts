/** Permission store — sync mtime-cached singleton over
 *  ~/.lucky/permissions.json. Atomic rename-bak write + directory-watch
 *  hot-reload. Mirrors config/index.ts so the sync approval gate reads
 *  in-memory without per-call file I/O. */
import { readFileSync, copyFileSync, existsSync, realpathSync, statSync, watch, type FSWatcher } from 'fs'
import { join } from 'path'
import type { PermissionLayers, PermissionMode, PermissionRule } from './types.js'
import { VALID_MODES } from './types.js'
import { getLuckyDir } from '@lucky/home-paths'
import { atomicWriteJson } from '@lucky/settings/engine.js'

const PERMISSIONS_PATH = join(getLuckyDir(), 'permissions.json')
const PERMISSIONS_BAK = `${PERMISSIONS_PATH}.bak`

const EMPTY_LAYERS = (): PermissionLayers => ({ policy: [], user: [], project: [], local: [], session: [] })

interface PermissionFile {
  mode?: PermissionMode
  policy?: unknown
  user?: unknown
  project?: unknown
  local?: unknown
  session?: unknown
}

let layers: PermissionLayers = EMPTY_LAYERS()
let mode: PermissionMode = 'default'
let permCachedMtime = 0
let permWatcherStarted = false
let permWatcher: FSWatcher | null = null
let permWatchTimer: NodeJS.Timeout | null = null
/** Coalesce a burst of watcher events (an atomic save reports several). */
const WATCH_DEBOUNCE_MS = 100

/** permissions.json and the temp names its atomic write uses. */
function isPermissionsFile(name: string | Buffer | null): boolean {
  if (name === null) return true
  const s = name.toString()
  return s === 'permissions.json' || s.startsWith('permissions.json.tmp.')
}

/** Coerce a parsed blob into a clean PermissionLayers, dropping malformed rules
 *  so a hand-edit typo can't crash the approval gate. */
function normalizeLayers(raw: PermissionFile | null | undefined): PermissionLayers {
  const pick = (k: 'policy' | 'user' | 'project' | 'local' | 'session'): PermissionRule[] => {
    const arr = raw?.[k]
    if (!Array.isArray(arr)) return []
    return arr.filter(
      (r): r is PermissionRule =>
        !!r &&
        typeof r === 'object' &&
        typeof (r as PermissionRule).toolName === 'string' &&
        ['allow', 'deny', 'ask'].includes((r as PermissionRule).behavior),
    )
  }
  return {
    policy: pick('policy'),
    user: pick('user'),
    project: pick('project'),
    local: pick('local'),
    session: pick('session'),
  }
}

function startPermissionWatcher(): void {
  if (permWatcherStarted) return
  const dir = getLuckyDir()
  if (!existsSync(dir)) return
  permWatcherStarted = true
  const schedule = (): void => {
    if (permWatchTimer !== null) clearTimeout(permWatchTimer)
    permWatchTimer = setTimeout(() => {
      permWatchTimer = null
      try {
        reload()
      } catch {
        /* keep last good */
      }
    }, WATCH_DEBOUNCE_MS)
    permWatchTimer.unref()
  }
  try {
    // Realpath expands Windows 8.3 short paths; libuv's fs.watch asserts when
    // the watched root and the reported event path disagree.
    const watcher = watch(realpathSync.native(dir), { persistent: false }, (_event, filename) => {
      if (isPermissionsFile(filename)) schedule()
    })
    watcher.on('error', () => {
      watcher.close()
      if (permWatcher === watcher) permWatcher = null
      permWatcherStarted = false
    })
    permWatcher = watcher
  } catch {
    permWatcherStarted = false
  }
}

/** Sync reload with mtime cache — re-reads the file only when its mtime
 *  changes, then refreshes both the rule layers and the persisted mode. */
function reload(): void {
  startPermissionWatcher()
  if (!existsSync(PERMISSIONS_PATH)) {
    layers = EMPTY_LAYERS()
    mode = 'default'
    permCachedMtime = 0
    return
  }
  const mtime = statSync(PERMISSIONS_PATH).mtimeMs
  if (mtime === permCachedMtime) return
  try {
    const raw = JSON.parse(readFileSync(PERMISSIONS_PATH, 'utf-8')) as PermissionFile
    layers = normalizeLayers(raw)
    mode = VALID_MODES.includes(raw.mode as PermissionMode) ? (raw.mode as PermissionMode) : 'default'
    permCachedMtime = mtime
  } catch {
    // keep the last good in-memory state on parse failure (config parity: never clobber)
  }
}

/** Sync load with mtime cache — returns the in-memory layers singleton
 *  (config.loadConfig parity). */
export function loadPermissions(): PermissionLayers {
  reload()
  return layers
}

/** The persisted runtime mode (CC settings.permissions.defaultMode). */
export function loadPermissionMode(): PermissionMode {
  reload()
  return mode
}

/** Atomic write (backup copy + temp-file rename) preserving whichever of
 *  layers/mode the caller didn't touch, then update the in-memory cache +
 *  mtime. A failed write leaves the existing file intact instead of moving it
 *  away to the backup path. */
function writeRaw(nextLayers: PermissionLayers, nextMode: PermissionMode): void {
  if (existsSync(PERMISSIONS_PATH)) {
    try {
      copyFileSync(PERMISSIONS_PATH, PERMISSIONS_BAK)
    } catch {
      /* best-effort backup */
    }
  }
  atomicWriteJson(PERMISSIONS_PATH, { mode: nextMode, ...nextLayers })
  layers = nextLayers
  mode = nextMode
  permCachedMtime = statSync(PERMISSIONS_PATH).mtimeMs
  startPermissionWatcher()
}

/** Swap the rule layers, keeping the current mode. Mirrors config.writeConfig. */
export function writePermissions(perms: PermissionLayers): void {
  writeRaw(perms, mode)
}

/** CC PermissionUpdate setMode parity: persist the new mode, keeping the rules. */
export function writePermissionMode(next: PermissionMode): void {
  writeRaw(layers, next)
}

/** Boot init — ensure the permissions file exists (empty on first run), then
 *  prime the in-memory store + watcher. Called from bootstrap. */
export function initPermissionStore(): void {
  if (!existsSync(PERMISSIONS_PATH)) writePermissions(EMPTY_LAYERS())
  reload()
}
