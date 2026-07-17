import { existsSync, readFileSync, writeFileSync, renameSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

/** CC `SKILL_USAGE_DEBOUNCE_MS` (skillUsageTracking.ts:3): a burst of calls for
 *  the same skill collapses to one write per minute. The ranking uses a 7-day
 *  half-life, so sub-minute granularity is irrelevant — bailing before the I/O
 *  keeps the keystroke path off the disk. */
const SKILL_USAGE_DEBOUNCE_MS = 60_000;
const USAGE_PATH = join(getLuckyDir(), "usage.json");

type SkillUsageEntry = { usageCount: number; lastUsedAt: number };
type SkillUsageMap = Record<string, SkillUsageEntry>;

// Process-lifetime debounce cache (CC lastWriteBySkill).
const lastWriteBySkill = new Map<string, number>();
// In-memory cache of the parsed map so `getSkillUsageScore` (called per visible
// command per keystroke in commandSuggestions) never hits the disk after the
// first read. Only `recordSkillUsage` mutates it, and it updates the cache in
// place, so the process never sees a stale value (mirrors CC's cached
// `getGlobalConfig` + `saveGlobalConfig` updating it).
let cachedMap: SkillUsageMap | null = null;

/** Parse the usage map; a missing or unparseable file is an empty map. The
 *  file is pure derived state, so a bad byte just means we restart counting. */
function readUsage(): SkillUsageMap {
  if (cachedMap) return cachedMap;
  try {
    if (existsSync(USAGE_PATH)) {
      cachedMap = JSON.parse(readFileSync(USAGE_PATH, "utf-8")) as SkillUsageMap;
      return cachedMap;
    }
  } catch {
    /* fall through to empty */
  }
  cachedMap = {};
  return cachedMap;
}

/** Atomic write via tmp+rename (same shape as config.ts writeConfig) so a crash
 *  mid-write can't leave a truncated usage.json. Mutates the cached map in
 *  place before writing so a same-tick `getSkillUsageScore` sees the bump. */
function writeUsage(map: SkillUsageMap): void {
  const tmp = USAGE_PATH + ".tmp";
  writeFileSync(tmp, JSON.stringify(map, null, 2));
  renameSync(tmp, USAGE_PATH);
}

/** CC `recordSkillUsage` (skillUsageTracking.ts:13): bump usageCount +
 *  lastUsedAt for a skill/command, debounced per-key. Persisted to
 *  ~/.lucky/usage.json — a dedicated file (not config.json) so usage writes
 *  never trip the config mtime hot-reload + onConfigChange listeners. */
export function recordSkillUsage(skillName: string): void {
  const now = Date.now();
  const lastWrite = lastWriteBySkill.get(skillName);
  if (lastWrite !== undefined && now - lastWrite < SKILL_USAGE_DEBOUNCE_MS) return;
  lastWriteBySkill.set(skillName, now);
  const map = readUsage();
  const existing = map[skillName];
  map[skillName] = {
    usageCount: (existing?.usageCount ?? 0) + 1,
    lastUsedAt: now,
  };
  writeUsage(map);
}

/** CC `getSkillUsageScore` (skillUsageTracking.ts:44): frequency × recency with
 *  a 7-day half-life so recent heavy use outranks stale heavy use. Recency is
 *  floored at 0.1 so a heavily-used but old skill isn't completely buried. */
export function getSkillUsageScore(skillName: string): number {
  const entry = readUsage()[skillName];
  if (!entry) return 0;
  const daysSinceUse = (Date.now() - entry.lastUsedAt) / (1000 * 60 * 60 * 24);
  const recencyFactor = Math.pow(0.5, daysSinceUse / 7);
  return entry.usageCount * Math.max(recencyFactor, 0.1);
}
