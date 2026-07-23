import { readdir } from "node:fs/promises";
import { statSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Re-exec self under tsx so path aliases (@/...) resolve, then run.
const here = dirname(fileURLToPath(import.meta.url));
const self = join(here, "migrate.mjs");
if (!process.env.LUCKY_RUN) {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--no-warnings", self, ...process.argv.slice(2)],
    { stdio: "inherit", env: { ...process.env, LUCKY_RUN: "1" } },
  );
  process.exit(r.status ?? 1);
}

const {
  pruneOldCheckpoints,
  reindexThreadFts,
  rebuildFts,
  migrateFtsTokenizer,
  migrateExternalizeBlobs,
  migratePageSize,
  backfillTrigramFts,
} = await import("@/agents/checkpoint.js");
const { loadConfig } = await import("@/config/index.js");
const { getLuckyDir } = await import("@/config/index.js");

const sessionsDir = join(getLuckyDir(), "sessions");
const filter = process.argv[2];

const names = (await readdir(sessionsDir, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name);
const todo = filter ? names.filter((n) => n === filter) : names;
if (todo.length === 0) {
  console.log(`No sessions in ${sessionsDir}${filter ? ` matching "${filter}"` : ""}.`);
  process.exit(0);
}

const mb = (n) => (n / 1024 / 1024).toFixed(2);
const threshold = loadConfig().compaction.blobExternalizeBytes;
const start = Date.now();
console.log(`Migrating ${todo.length} session(s) in ${sessionsDir}\n`);
let totalBefore = 0;
let totalAfter = 0;
for (const name of todo) {
  const t = Date.now();
  const dbFile = join(sessionsDir, name, "checkpoints.db");
  try {
    // One-time schema/data migrations — idempotent, no-op when not needed.
    const ftsRebuilt = migrateFtsTokenizer(name);
    if (ftsRebuilt) reindexThreadFts(name);
    const ext = migrateExternalizeBlobs(name, threshold);
    migratePageSize(name);
    backfillTrigramFts(name);
    rebuildFts(name);
    pruneOldCheckpoints(name);
    // VACUUM rebuilds the db file, releasing the pages UPDATE/DELETE marked
    // free (lc_kwargs strips + externalise rewrites). Measure the real
    // before/after on the file itself — page_count*page_size doesn't drop
    // until VACUUM runs, so it would report zero savings mid-loop.
    const before = existsSync(dbFile) ? statSync(dbFile).size : 0;
    if (before > 0) {
      const vdb = new (await import("better-sqlite3")).default(dbFile);
      // System prompts aren't archived (regenerated each turn) — drop any
      // legacy rows so the archive holds only real conversation messages.
      vdb.prepare(`DELETE FROM messages WHERE role IN ('system', 'systemmessage')`).run();
      vdb.prepare(`DELETE FROM messages_fts WHERE role IN ('system', 'systemmessage')`).run();
      vdb.exec("VACUUM");
      vdb.close();
    }
    const after = existsSync(dbFile) ? statSync(dbFile).size : 0;
    totalBefore += before;
    totalAfter += after;
    console.log(`  ✓ ${name.padEnd(20)} ${mb(before).padStart(8)} MB → ${mb(after).padStart(8)} MB  (saved ${mb(before - after)} MB)  rewrote ${ext.rewritten}/${ext.scanned}  [${Date.now() - t}ms]`);
  } catch (e) {
    console.error(`  ✗ ${name}: ${e.message}`);
  }
}
console.log(`\nDone in ${Date.now() - start}ms — total ${mb(totalBefore)} MB → ${mb(totalAfter)} MB (saved ${mb(totalBefore - totalAfter)} MB)`);

// ── v2 migration: wipe legacy `__compaction_summary__` rows ──
//
// User decision: hard destructive replacement. Old summary HumanMessages
// (id = `__compaction_summary__`) were written by the pre-hermes-center
// code path with no `previousSummary` / `compactionSummaryAt` metadata —
// the new path stamps those and writes them via the hermes-center lock,
// so a pre-existing row's stale text would dominate the iterative-update
// prompt on the next auto-compact. Drop them once, mark done.
//
// Idempotent: `DELETE` is a no-op when no rows match; the marker file
// short-circuits subsequent runs.
const { writeFileSync, openSync, closeSync } = await import("node:fs");
const v2Marker = join(getLuckyDir(), ".migration-v2");
if (existsSync(v2Marker)) {
  console.log(`\nv2 migration: already applied (${v2Marker}); skipping`);
} else {
  let dropped = 0;
  for (const name of names) {
    const dbFile = join(sessionsDir, name, "checkpoints.db");
    if (!existsSync(dbFile)) continue;
    try {
      const vdb = new (await import("better-sqlite3")).default(dbFile);
      const r = vdb.prepare(`DELETE FROM messages WHERE id = ?`).run("__compaction_summary__");
      vdb.close();
      if (r.changes > 0) dropped += r.changes;
    } catch (e) {
      console.error(`  ✗ ${name}: v2 wipe failed: ${e.message}`);
    }
  }
  // Touch the marker (no payload — presence is the signal).
  try {
    closeSync(openSync(v2Marker, "w"));
  } catch {}
  console.log(`\nv2 migration: dropped ${dropped} legacy __compaction_summary__ row(s); marked ${v2Marker}`);
}

console.log(`\nNew sessions auto-index on every turn; you can run \`lucky serve\` now.`);
process.exit(0);
