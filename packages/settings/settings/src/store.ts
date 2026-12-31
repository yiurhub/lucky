import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
/**
 * Config loader/orchestrator — hermes config-engine port (load + save pipelines).
 *
 *  Load:  defaults → deep-merge → validate → `${VAR}` expand →
 *         mtime+env-snapshot cache → last-known-good fallback.
 *  Save:  preserve `${VAR}` templates → strip default-valued keys → atomic write.
 *
 *  Defaults come from `createDefaultConfig()` (`defaults.ts`); Zod (`schemas.ts`)
 *  only validates. `config` stays a reassignable `let` singleton that plugins
 *  read live, and every public symbol keeps its existing signature.
 */
import { join, resolve } from 'path'
import { homedir } from 'os'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'fs'
import { LuckyConfigSchema, type LuckyConfig, type Provider, type Model, type Persona } from './schemas.js'
import { createDefaultConfig } from './defaults.js'
import { getLuckyDir } from '@lucky/home-paths'
import {
  deepMerge,
  expandEnvVars,
  envRefSnapshot,
  explicitConfigPaths,
  stripDefaultValues,
  preserveEnvRefTemplates,
  cfgGet,
  atomicWriteJson,
  backupCorruptConfig,
} from './engine.js'
import { loadDotenv, getEnvPath } from './env.js'
import { dispatch, EVENTS } from '@lucky/events'

export type { Persona, LuckyConfig, Provider, Model }
export { getEnvPath, loadDotenv, cfgGet }

const CONFIG_PATH = join(getLuckyDir(), 'config.json')

/** Reassignable config singleton — updated in place by `loadConfig`; plugins
 *  read this live. */
export let config!: LuckyConfig

// In-process cache state.
let cachedSig: string | null = null
let cachedEnvSnap: Record<string, string | undefined> | null = null
/** Last fully-loaded (expanded, validated) config — served in-memory when the
 *  on-disk file goes corrupt, so a running process never loses its config. */
let lastKnownGood: LuckyConfig | null = null
/** Per-(mtime,size) warn dedup so a persistently-corrupt file logs once, not on
 *  every load attempt (the watcher polls every 2s). */
const warnedSigs = new Set<string>()

export function ensureLuckyDir(): void {
  const dir = getLuckyDir()
  try {
    statSync(dir)
  } catch {
    mkdirSync(dir, { recursive: true })
  }
}

// --- Bidirectional config file watching ---
let watcherStarted = false
let configWatcher: FSWatcher | undefined
let configWatchTimer: NodeJS.Timeout | undefined
type ConfigChangeListener = (config: LuckyConfig) => void
const configListeners: ConfigChangeListener[] = []
/** Coalesce a burst of watcher events (an atomic save reports several). */
const WATCH_DEBOUNCE_MS = 100

/** config.json and the temp names its atomic write uses — the rest of the
 *  lucky home (usage.db and its WAL, corrupt backups) must not trigger a reload. */
function isConfigFile(name: string | Buffer | null): boolean {
  if (name === null) return true
  const s = name.toString()
  return s === 'config.json' || s.startsWith('config.json.tmp.')
}

/** Register a callback that fires whenever config.json changes on disk. */
export function onConfigChange(fn: ConfigChangeListener): () => void {
  configListeners.push(fn)
  return () => {
    const i = configListeners.indexOf(fn)
    if (i >= 0) configListeners.splice(i, 1)
  }
}

function notifyConfigListeners(cfg: LuckyConfig) {
  for (const fn of configListeners) fn(cfg)
}

function startConfigWatcher() {
  if (watcherStarted) return
  ensureLuckyDir()
  watcherStarted = true
  const schedule = (): void => {
    if (configWatchTimer !== undefined) clearTimeout(configWatchTimer)
    configWatchTimer = setTimeout(() => {
      configWatchTimer = undefined
      try {
        const c = loadConfig()
        notifyConfigListeners(c)
        dispatch(EVENTS.CONFIG_CHANGED)
      } catch {}
    }, WATCH_DEBOUNCE_MS)
    configWatchTimer.unref()
  }
  try {
    // Realpath expands Windows 8.3 short paths (e.g. ADMINI~1 in temp dirs);
    // libuv's fs.watch asserts when the watched root and event path disagree.
    const dir = realpathSync.native(getLuckyDir())
    const watcher = watch(dir, { persistent: false }, (_event, filename) => {
      if (isConfigFile(filename)) schedule()
    })
    watcher.on('error', () => {
      watcher.close()
      if (configWatcher === watcher) configWatcher = undefined
      watcherStarted = false
    })
    configWatcher = watcher
  } catch (e) {
    watcherStarted = false
    logger('settings').warn({ err: errorMessage(e) }, 'config watch failed')
  }
}

// --- Load pipeline ---

/** Read signature (mtimeMs+size), or null when config.json is absent. */
function readSig(): string | null {
  try {
    const st = statSync(CONFIG_PATH)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

/** Has any env var referenced by the cached snapshot drifted since load?
 *  Catches a late `.env` load or in-process key rotation that mtime/size can't
 *  see — the file is unchanged, but its `${VAR}` values would resolve
 *  differently, so the cache must miss and re-expand. */
function envSnapshotChanged(snap: Record<string, string | undefined>): boolean {
  for (const k of Object.keys(snap)) if (process.env[k] !== snap[k]) return true
  return false
}

/** Commit a freshly-loaded config: remember last-known-good, cache the
 *  signature + env-ref snapshot (taken from the unexpanded validated tree so
 *  the refs are still present), start the watcher. */
function commit(validated: LuckyConfig, expanded: LuckyConfig, sig: string | null): void {
  lastKnownGood = expanded
  config = expanded
  cachedSig = sig
  cachedEnvSnap = envRefSnapshot(validated)
  if (sig) warnedSigs.delete(sig)
  startConfigWatcher()
}

/** Best-effort recovery when the on-disk config can't be parsed/validated:
 *  back the broken file up, warn once per signature, then serve the
 *  last-known-good (running process) or fresh defaults (cold start). Hermes
 *  self-heals rather than blocking boot; the user's file is never clobbered. */
function recoverFromParseFailure(sig: string, phase: string): LuckyConfig {
  const bak = backupCorruptConfig(CONFIG_PATH, Date.now())
  if (!warnedSigs.has(sig)) {
    warnedSigs.add(sig)
    const how = lastKnownGood
      ? 'serving last-known-good config in-memory'
      : 'serving defaults — fix or restore config.json and it reloads'
    logger('settings').error(
      { phase, backup: bak ?? null, recovery: how },
      'config.json failed — self-healing',
    )
  }
  const serve = lastKnownGood ?? expandEnvVars(LuckyConfigSchema.parse(createDefaultConfig()))
  config = serve
  return serve
}

/** Load config with mtime+env-snapshot hot reload. First run seeds a complete,
 *  discoverable config.json; a corrupt file falls back to last-known-good or
 *  defaults. Never writes back except the first-run seed (documented invariant
 *  — the old bug re-wrote user edits with merged defaults on every load). */
export function loadConfig(): LuckyConfig {
  ensureLuckyDir()
  const sig = readSig()

  if (cachedSig !== null && sig === cachedSig && cachedEnvSnap !== null && !envSnapshotChanged(cachedEnvSnap)) {
    return config
  }

  // First run: seed a full config (a new user sees every option, not a
  // near-empty stripped file).
  if (sig === null) {
    const seed = createDefaultConfig()
    atomicWriteJson(CONFIG_PATH, seed)
    const validated = LuckyConfigSchema.parse(seed)
    const expanded = expandEnvVars(validated)
    commit(validated, expanded, readSig())
    return expanded
  }

  const rawText = readFileSync(CONFIG_PATH, 'utf-8')
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(rawText) as Record<string, unknown>
  } catch (err) {
    return recoverFromParseFailure(sig, `JSON parse (${errorMessage(err)})`)
  }

  try {
    const merged = deepMerge(createDefaultConfig(), raw as Partial<LuckyConfig>)
    const validated = LuckyConfigSchema.parse(merged)
    const expanded = expandEnvVars(validated)
    commit(validated, expanded, sig)
    return expanded
  } catch (err) {
    return recoverFromParseFailure(sig, `validation (${errorMessage(err)})`)
  }
}

// --- Save pipeline ---

export interface WriteConfigOptions {
  /** Strip keys whose values equal the defaults before writing (default true —
   *  programmatic saves persist only the user's overrides). */
  stripDefaults?: boolean
}

/** Read the raw (un-normalised, un-expanded) on-disk config, or {} if absent. */
function readRawConfig(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Refuse to overwrite an unreadable config — the save pipeline needs a valid
 *  raw read to build the preserve set and restore env-ref templates. An absent
 *  file is fine (first write). */
function requireReadableBeforeWrite(): void {
  if (!existsSync(CONFIG_PATH)) return
  try {
    JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'))
  } catch (err) {
    throw new Error(
      `Refusing to write config.json — current file is unparseable (${errorMessage(err)}). Fix or remove it first.`,
      { cause: err },
    )
  }
}

/** Persist config. By default strips default-valued keys (hermes minimalism)
 *  and restores `${VAR}` templates where the value still matches the loaded
 *  expansion, so an expanded plaintext secret is never written and the file
 *  stays minimal. Atomic (temp + fsync + rename); invalidates the load cache. */
export function writeConfig(cfg: LuckyConfig, opts: WriteConfigOptions = {}): void {
  const strip = opts.stripDefaults ?? true
  ensureLuckyDir()
  requireReadableBeforeWrite()

  const rawExisting = readRawConfig()
  const explicit = explicitConfigPaths(rawExisting)
  let normalized = preserveEnvRefTemplates(cfg, rawExisting, lastKnownGood ?? undefined) as Record<string, unknown>

  if (strip) {
    const preserve = new Set<string>(explicit)
    normalized = stripDefaultValues(normalized, createDefaultConfig(), preserve)
  }
  atomicWriteJson(CONFIG_PATH, normalized)
  cachedSig = null // force the next loadConfig to re-read the new bytes
}

/** Drop the cache and reload — call after programmatic writes. */
export function reloadConfig(): LuckyConfig {
  cachedSig = null
  return loadConfig()
}

/** Resolve the persona id bound to a session — config.json's `personas`
 *  map is the single source of truth. */
export function getSessionPersona(sessionId: string): string {
  return loadConfig().personas?.[sessionId] ?? 'lucky'
}

export function getApiPort(): number {
  return loadConfig().api.port
}

/** The configured default working directory in absolute form (`~` expanded),
 *  or undefined when unset — the caller keeps its own fallback. Only read at
 *  session creation: a dsh session header's cwd is immutable. */
export function getDefaultCwd(): string | undefined {
  const raw = loadConfig().defaults.cwd
  return raw ? resolve(raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw) : undefined
}
