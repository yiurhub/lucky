/** Config-merge + schema-migration helpers. Extracted from `src/config/index.ts`
 *  so each is unit-testable without `~/.lucky/` I/O. The config loader
 *  became tangled — `deepMerge` and `migrateCompaction` are pure functions
 *  with clear contracts, but they were module-private inside a 188-line
 *  loader that also touched the filesystem. */

type Plain = Record<string, unknown>;

/** Recursive deep merge. `undefined` keys in `overlay` are skipped
 *  (so `{ a: undefined }` doesn't clobber `base.a`). Plain objects on
 *  both sides recurse; arrays and primitives replace. `null` replaces
 *  (does NOT deep-merge with a null base). */
export function deepMerge<T extends Record<string, any>>(base: T, overlay: Partial<T>): T {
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

/** In-place schema migration for the compaction section. Old `keepRecent`
 *  (message count) + `summaryMaxChars` → new `keepRecentTokens` /
 *  `summaryMaxTokens` (chars → tokens at ~4 chars/token). Idempotent.
 *
 *  MUTATES the passed object — the loader runs this before merging
 *  with the schema defaults, so any key it leaves behind is shadowed by
 *  the deeper validation step. Don't use it on shared/frozen objects. */
export function migrateCompaction(raw: any): void {
  if (!raw.compaction) return;
  const c = raw.compaction as Plain;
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
