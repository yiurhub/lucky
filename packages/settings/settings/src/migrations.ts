/** Versioned config-migration registry — hermes `migrate_config` equivalent.
 *  Each entry carries a target `version`; `runMigrations` applies every step
 *  whose version exceeds the file's stored `configVersion`, then stamps the
 *  current schema version. Steps are pure in-place transforms of the raw (pre-
 *  merge, pre-expand) object, best-effort (a throwing step is skipped, not
 *  fatal — a partial migration still beats blocking boot). */
import { coerceConfigVersion } from './engine.js'
import { CONFIG_VERSION as CURRENT_VERSION } from './defaults.js'
import { PROVIDER_CATEGORIES } from './schemas.js'

type Plain = Record<string, unknown>

export interface Migration {
  /** The schema version this step produces. */
  version: number
  description: string
  /** Mutates `raw` in place. Idempotent: re-running on an already-migrated
   *  object is a no-op (guards against version-field corruption). */
  apply: (raw: Plain) => void
}

/** v1: compaction message-count/char limits → token budget
 *  (`keepRecent`×500 → `keepRecentTokens`, `summaryMaxChars`÷4 →
 *  `summaryMaxTokens`; drop the no-op `maxPasses`; backfill
 *  `toolOutputTrimChars`). Kept as a step so an existing file on the old
 *  schema upgrades cleanly on first load under the new engine. */
function migrateCompactionV1(raw: Plain): void {
  const c = raw.compaction as Plain | undefined
  if (!c) return
  if (typeof c.keepRecent === 'number' && typeof c.keepRecentTokens !== 'number') {
    c.keepRecentTokens = c.keepRecent * 500
    delete c.keepRecent
  }
  if (typeof c.summaryMaxChars === 'number' && typeof c.summaryMaxTokens !== 'number') {
    c.summaryMaxTokens = Math.max(1, Math.floor(c.summaryMaxChars / 4))
    delete c.summaryMaxChars
  }
  delete c.maxPasses
  if (typeof c.toolOutputTrimChars !== 'number') c.toolOutputTrimChars = 500
}

/** v2: provider categories joined cc-switch's `ProviderCategory` union — the
 *  five previously-documented lucky values carry over unchanged; anything else
 *  (hand-edited or from an older experiment) falls back to "custom" so the
 *  z.enum in ProviderSchema never rejects an existing file. */
function migrateProviderCategoriesV2(raw: Plain): void {
  const providers = (raw.models as Plain | undefined)?.providers as Plain | undefined
  if (!providers || typeof providers !== 'object') return
  for (const p of Object.values(providers)) {
    if (!p || typeof p !== 'object') continue
    const rec = p as Plain
    const category = rec.category
    if (category === undefined) continue
    if (typeof category !== 'string' || !(PROVIDER_CATEGORIES as readonly string[]).includes(category)) rec.category = 'custom'
  }
}

/** v3: an empty `defaults.tts.primary` now resolves to the built-in `edge`
 *  engine, so the TTS page and chat playback have a default from first boot. */
function migrateTtsPrimaryV3(raw: Plain): void {
  const defaults = raw.defaults as Plain | undefined
  const tts = defaults?.tts as Plain | undefined
  if (tts && (tts.primary === '' || tts.primary === undefined)) tts.primary = 'edge'
}

/** Ordered by `version`. Add new steps by appending; never edit a shipped step
 *  (bump a fresh version instead) so already-migrated files stay stable. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: 'compaction: keepRecent/summaryMaxChars/maxPasses → token-based',
    apply: migrateCompactionV1,
  },
  {
    version: 2,
    description: 'providers: categories normalized onto the cc-switch union',
    apply: migrateProviderCategoriesV2,
  },
  {
    version: 3,
    description: 'tts: empty primary defaults to the built-in edge engine',
    apply: migrateTtsPrimaryV3,
  },
]

/** Apply every step past `raw.configVersion`, then stamp the current version.
 *  Version is coerced defensively (bool/garbage/missing → 0), so a corrupted
 *  version field re-runs all steps harmlessly rather than skipping them. */
export function runMigrations(raw: Plain): void {
  const current = coerceConfigVersion(raw.configVersion)
  for (const m of MIGRATIONS) {
    if (current < m.version) {
      try {
        m.apply(raw)
      } catch {
        /* best-effort: a failed step must not block load */
      }
    }
  }
  raw.configVersion = CURRENT_VERSION
}
