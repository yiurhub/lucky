import { __esmMin } from "../../_virtual/_rolldown/runtime.mjs";
import { init_defaults } from "./defaults.mjs";
import { coerceConfigVersion, init_engine } from "./engine.mjs";
//#region src/config/migrations.ts
/** v1: compaction message-count/char limits → token budget
*  (`keepRecent`×500 → `keepRecentTokens`, `summaryMaxChars`÷4 →
*  `summaryMaxTokens`; drop the no-op `maxPasses`; backfill
*  `toolOutputTrimChars`). Kept as a step so an existing file on the old
*  schema upgrades cleanly on first load under the new engine. */
function migrateCompactionV1(raw) {
	const c = raw.compaction;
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
/** Apply every step past `raw.configVersion`, then stamp the current version.
*  Version is coerced defensively (bool/garbage/missing → 0), so a corrupted
*  version field re-runs all steps harmlessly rather than skipping them. */
function runMigrations(raw) {
	const current = coerceConfigVersion(raw.configVersion);
	for (const m of MIGRATIONS) if (current < m.version) try {
		m.apply(raw);
	} catch {}
	raw.configVersion = 1;
}
var MIGRATIONS;
var init_migrations = __esmMin((() => {
	init_engine();
	init_defaults();
	MIGRATIONS = [{
		version: 1,
		description: "compaction: keepRecent/summaryMaxChars/maxPasses → token-based",
		apply: migrateCompactionV1
	}];
}));
//#endregion
init_migrations();
export { MIGRATIONS, init_migrations, runMigrations };
