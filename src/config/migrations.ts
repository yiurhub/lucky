/** Versioned config-migration registry — hermes `migrate_config` equivalent.
 *  Each entry carries a target `version`; `runMigrations` applies every step
 *  whose version exceeds the file's stored `configVersion`, then stamps the
 *  current schema version. Steps are pure in-place transforms of the raw (pre-
 *  merge, pre-expand) object, best-effort (a throwing step is skipped, not
 *  fatal — a partial migration still beats blocking boot). */
import { coerceConfigVersion } from "./engine.js";
import { CONFIG_VERSION as CURRENT_VERSION } from "./defaults.js";

type Plain = Record<string, any>;

export interface Migration {
  /** The schema version this step produces. */
  version: number;
  description: string;
  /** Mutates `raw` in place. Idempotent: re-running on an already-migrated
   *  object is a no-op (guards against version-field corruption). */
  apply: (raw: Plain) => void;
}

/** v1: compaction message-count/char limits → token budget
 *  (`keepRecent`×500 → `keepRecentTokens`, `summaryMaxChars`÷4 →
 *  `summaryMaxTokens`; drop the no-op `maxPasses`; backfill
 *  `toolOutputTrimChars`). Kept as a step so an existing file on the old
 *  schema upgrades cleanly on first load under the new engine. */
function migrateCompactionV1(raw: Plain): void {
  const c = raw.compaction as Plain | undefined;
  if (!c) return;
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

/** Ordered by `version`. Add new steps by appending; never edit a shipped step
 *  (bump a fresh version instead) so already-migrated files stay stable. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, description: "compaction: keepRecent/summaryMaxChars/maxPasses → token-based", apply: migrateCompactionV1 },
];

/** Apply every step past `raw.configVersion`, then stamp the current version.
 *  Version is coerced defensively (bool/garbage/missing → 0), so a corrupted
 *  version field re-runs all steps harmlessly rather than skipping them. */
export function runMigrations(raw: Plain): void {
  const current = coerceConfigVersion(raw.configVersion);
  for (const m of MIGRATIONS) {
    if (current < m.version) {
      try { m.apply(raw); } catch { /* best-effort: a failed step must not block load */ }
    }
  }
  raw.configVersion = CURRENT_VERSION;
}
