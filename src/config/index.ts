import { homedir } from "os";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, statSync, watchFile } from "fs";
import { LuckyConfigSchema, type LuckyConfig, type Provider, type Model, type Persona, type SessionPersona } from "./schemas.js";

export type { Persona, LuckyConfig, Provider, Model, SessionPersona };

const LUCKY_DIR = join(homedir(), ".lucky");
const CONFIG_PATH = join(LUCKY_DIR, "config.json");

// Config singleton — updated by loadConfig(), read directly by consumers.
// The watcher calls loadConfig() on file change, which updates this reference.
export let config: LuckyConfig = null!;
let cachedMtime = 0;

export function getLuckyDir(): string { return LUCKY_DIR; }

export function ensureLuckyDir(): void {
  if (!existsSync(LUCKY_DIR)) mkdirSync(LUCKY_DIR, { recursive: true });
}

// --- Bidirectional config file watching ---
let watcherStarted = false;
type ConfigChangeListener = (config: LuckyConfig) => void;
const configListeners: ConfigChangeListener[] = [];

/** Register a callback that fires whenever config.json changes on disk. */
export function onConfigChange(fn: ConfigChangeListener): () => void {
  configListeners.push(fn);
  return () => { const i = configListeners.indexOf(fn); if (i >= 0) configListeners.splice(i, 1); };
}

function notifyConfigListeners(config: LuckyConfig) {
  for (const fn of configListeners) fn(config);
}

function startConfigWatcher() {
  if (watcherStarted) return;
  ensureLuckyDir();
  if (!existsSync(CONFIG_PATH)) return;
  watcherStarted = true;
  watchFile(CONFIG_PATH, { interval: 2000 }, () => {
    try { const c = loadConfig(); notifyConfigListeners(c); } catch {}
  });
}

/** Build the minimal seed config for first run. Zod fills every leaf
 *  default via the schema — no business values are hardcoded here.
 *  Only the path-dependent bits (memory.dataDir) live in code because
 *  they reference the lucky home dir. */
function getDefaultConfig(): LuckyConfig {
  return LuckyConfigSchema.parse({
    models: { providers: {} },
    api: { port: 14521 },
    defaults: { model: { primary: "" }, tts: { primary: "" } },
    memory: { dataDir: join(LUCKY_DIR, "workspaces", "memory") },
  });
}

const BAK_PATH = CONFIG_PATH + ".bak";

function deepMerge<T extends Record<string, any>>(base: T, overlay: Partial<T>): T {
  const out = { ...base } as any;
  for (const key of Object.keys(overlay)) {
    const ov = (overlay as any)[key];
    if (ov === undefined) continue;
    if (ov !== null && typeof ov === "object" && !Array.isArray(ov) && typeof out[key] === "object" && out[key] !== null && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], ov);
    } else {
      out[key] = ov;
    }
  }
  return out;
}

/** Write config with atomic backup: rename old → .bak first, then write new.
 *  If write is interrupted (force exit), .bak preserves the last known good state. */
export function writeConfig(config: LuckyConfig): void {
  if (existsSync(CONFIG_PATH)) {
    try { renameSync(CONFIG_PATH, BAK_PATH); } catch {}
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

/** Fill missing fields from defaults, validate, and return the complete config. */
function normalize(raw: string): LuckyConfig {
  const parsed = JSON.parse(raw);
  // Migration: old `compaction.keepRecent` (message count) +
  // `summaryMaxChars` (chars) + `maxPasses` (no-op loop) → new token-based
  // schema. Run before merge so the new keys aren't shadowed.
  migrateCompaction(parsed);
  const merged = deepMerge(getDefaultConfig(), parsed);
  return LuckyConfigSchema.parse(merged);
}

/** Drop deprecated `compaction.*` keys, map old names to the new
 *  token-based equivalents. Idempotent. */
function migrateCompaction(raw: any): void {
  if (!raw.compaction) return;
  const c = raw.compaction;
  if (typeof c.keepRecent === "number" && typeof c.keepRecentTokens !== "number") {
    c.keepRecentTokens = c.keepRecent * 500;
    delete c.keepRecent;
  }
  if (typeof c.summaryMaxChars === "number" && typeof c.summaryMaxTokens !== "number") {
    c.summaryMaxTokens = Math.max(1, Math.floor(c.summaryMaxChars / 4));
    delete c.summaryMaxChars;
  }
  delete c.maxPasses;
  if (typeof c.toolOutputTrimChars !== "number") c.toolOutputTrimChars = 500;
}

/** Load config with mtime-based hot-reload. Re-reads the file only if it changed since last read.
 *  On first load: writes a minimal seed (schema defaults filled by Zod) so the file
 *  exists for the watcher. On hot reload: parses the user's edits, validates, and updates
 *  the in-memory `config` — NEVER writes back. This is the fix for the previous bug
 *  where `writeConfig(result)` was called on every load, silently overwriting user
 *  edits with the deep-merged default set.
 *  On parse failure: tries the `.bak` in-memory; if that also fails, throws to the
 *  caller so bootstrap can exit cleanly with a fix-this-file message instead of
 *  clobbering the user's broken config with hardcoded defaults. */
export function loadConfig(): LuckyConfig {
  ensureLuckyDir();

  if (!existsSync(CONFIG_PATH)) {
    const def = getDefaultConfig();
    writeConfig(def);
    config = def;
    cachedMtime = statSync(CONFIG_PATH).mtimeMs;
    startConfigWatcher();
    return def;
  }

  const mtime = statSync(CONFIG_PATH).mtimeMs;
  if (config && mtime === cachedMtime) {
    return config;
  }

  const raw = readFileSync(CONFIG_PATH, "utf-8");
  let result: LuckyConfig;
  try {
    result = normalize(raw);
  } catch (err: any) {
    console.error(`[Config] Failed to parse config.json: ${err.message}`);
    if (existsSync(BAK_PATH)) {
      try {
        const bakRaw = readFileSync(BAK_PATH, "utf-8");
        result = normalize(bakRaw);
        console.error(`[Config] Recovered from backup (in-memory only — fix config.json to persist)`);
        config = result;
        cachedMtime = mtime;
        startConfigWatcher();
        return result;
      } catch (bakErr: any) {
        console.error(`[Config] Backup also corrupted: ${bakErr.message}`);
      }
    }
    throw new Error(`config.json is unparseable and no valid backup exists at ${CONFIG_PATH}.bak — fix ${CONFIG_PATH} manually before starting.`);
  }
  config = result;
  cachedMtime = mtime;
  startConfigWatcher();
  return result;
}

/** Resolve the persona id bound to a session. Reads the per-session
 *  `session.json` written by `setSessionPersona` (services/persona.ts),
 *  which is the source of truth — `config.personas[]` is only a legacy
 *  declarative binding that mirrors it on disk but is not authoritative. */
export function getSessionPersona(sessionId: string): string {
  const sessionFile = join(LUCKY_DIR, "sessions", sessionId, "session.json");
  if (!existsSync(sessionFile)) return "lucky";
  try {
    const parsed = JSON.parse(readFileSync(sessionFile, "utf-8")) as { persona?: string };
    return parsed.persona || "lucky";
  } catch {
    return "lucky";
  }
}

/** Reset the config cache — call after programmatic writes to config.json. */
export function reloadConfig(): LuckyConfig {
  config = null!;
  cachedMtime = 0;
  return loadConfig();
}

export function getApiPort(): number { return loadConfig().api.port; }
