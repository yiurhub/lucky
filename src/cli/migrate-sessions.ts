/** `migrate-sessions` — one-shot D2 tool: absorb every legacy
 *  ~/.lucky/sessions/<sid> row (session.json metadata + checkpoints.db
 *  transcript) into the dsh store, then DELETE the session dir — the dsh
 *  jsonl log becomes the only session storage. No `lucky` subcommand
 *  anymore — run the file directly:
 *
 *    node --import tsx src/cli/migrate-sessions.ts            (dry-run plan)
 *    node --import tsx src/cli/migrate-sessions.ts --apply    (absorb + delete)
 *    node --import tsx src/cli/migrate-sessions.ts --rebuild  (apply + rebuild partial logs)
 *
 *  Classes, per legacy dir:
 *   ① no dsh log → the dir's checkpoint (if any) seeds a fresh log — blob
 *      content inflates from ~/.lucky/file-history/<sid>/__blobs__ BEFORE any
 *      deletion — and the row's metadata lands as a config snapshot + title
 *      event;
 *   ② dsh log already present (projection-era) → metadata absorb only; when
 *      the checkpoint still holds messages the log may be partial (host-down
 *      turns), so `--rebuild` archives the log and re-seeds the full
 *      checkpoint history before the dir is deleted;
 *   ③ empty dir → nothing to absorb, left in place.
 *  Every absorbed dir is deleted as the finishing step of its own pass, so a
 *  rerun is idempotent: only not-yet-absorbed dirs remain. Blob content is
 *  read at seed time, so ~/.lucky/file-history/* is untouched here (the D1
 *  filesystem removal cleans it up later). Run with Lucky.exe closed: the
 *  embedded host's task board holds a process lock and a second host cannot
 *  boot alongside it. */
import { readdir, rm } from 'fs/promises';
import { join, resolve } from 'path';
import { fileURLToPath } from 'node:url';

export interface MigrateSessionsOptions {
  dryRun?: boolean;
  apply?: boolean;
  rebuild?: boolean;
  session?: string;
}

/** One session's classification + outcome line. */
interface MigrateRow {
  sid: string;
  action: 'migrate' | 'has-log' | 'skip';
  /** Messages left in the legacy checkpoint (the partial-log signal). */
  checkpoint: number;
  detail: string;
  title?: string;
}

/** Sids that already own a dsh log, from the store layout itself —
 *  `$DSH_HOME/sessions/<workspace-group>/<sid>/`. A directory walk instead of
 *  a store query on purpose: the CLI classifies BEFORE any session is
 *  entered, and an append-only medium can't be probed for "history exists"
 *  through the live store without first adopting it. */
async function dshLogSids(): Promise<Set<string>> {
  const { resolveDshHome } = await import('@deepseek-ai/dsh-home-paths');
  const out = new Set<string>();
  const root = join(resolveDshHome(), 'sessions');
  let groups: string[];
  try {
    groups = await readdir(root);
  } catch {
    return out;
  }
  await Promise.all(
    groups.map(async (g) => {
      try {
        for (const e of await readdir(join(root, g), { withFileTypes: true })) if (e.isDirectory()) out.add(e.name);
      } catch {
        /* raced group removal */
      }
    })
  );
  return out;
}

/** Classify every legacy session dir (no host needed): the row's metadata
 *  gates the absorb, the checkpoint's message count splits "seed-fresh" from
 *  "log may be partial", and the dsh-log walk splits seed-fresh from
 *  already-logged. */
async function classify(opts: MigrateSessionsOptions): Promise<MigrateRow[]> {
  const [{ SESSIONS_DIR }, { readLatestCheckpoint }, { getSession }] = await Promise.all([
    import('@/services/session/config.js'),
    import('@/agents/checkpoint/index.js'),
    import('@/services/session/config.js'),
  ]);
  const logSids = await dshLogSids();
  const entries = await readdir(SESSIONS_DIR, { withFileTypes: true });
  const dirs = entries
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((id) => !opts.session || id === opts.session);
  dirs.sort();
  const rows: MigrateRow[] = [];
  for (const sid of dirs) {
    const stored = await getSession(sid);
    const title = stored?.config.title ?? undefined;
    const raw = readLatestCheckpoint(sid)?.checkpoint?.channel_values?.messages;
    const checkpoint = Array.isArray(raw) ? raw.length : 0;
    let action: MigrateRow['action'];
    let detail: string;
    if (logSids.has(sid)) {
      action = 'has-log';
      detail =
        checkpoint > 0
          ? 'dsh log present + checkpoint history — log may be partial; `--rebuild` archives + re-seeds before deletion'
          : 'dsh log present — metadata absorb only';
    } else if (stored || checkpoint > 0) {
      action = 'migrate';
      detail = stored
        ? `no dsh log — metadata row + ${checkpoint} checkpoint msg(s) seed the log`
        : `no dsh log, no metadata row — ${checkpoint} checkpoint msg(s) seed the log`;
    } else {
      action = 'skip';
      detail = 'empty dir — nothing to absorb';
    }
    rows.push({ sid, action, checkpoint, detail, title });
  }
  return rows;
}

/** Move a sid's on-disk dsh log dirs OUT of the sessions root —
 *  `$DSH_HOME/lucky-pre-migrate-backups/<group>/<sid>-<stamp>/`. Renaming
 *  inside the sessions root is not an option: the persistence scanner
 *  validates every directory name against its log's header id, so a renamed
 *  dir makes each later boot's listSnapshots throw "corrupt session log" —
 *  the store's session list dies wholesale. Outside the scanner root the
 *  artifact survives intact and stays invisible. (dsh has no purge API;
 *  nothing is ever deleted.) */
async function archiveLogDirs(sid: string): Promise<number> {
  const { resolveDshHome } = await import('@deepseek-ai/dsh-home-paths');
  const home = resolveDshHome();
  const root = join(home, 'sessions');
  const backupRoot = join(home, 'lucky-pre-migrate-backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let groups: string[];
  try {
    groups = await readdir(root);
  } catch {
    return 0;
  }
  const fs = await import('fs/promises');
  let moved = 0;
  for (const g of groups) {
    const dir = join(root, g, sid);
    try {
      await fs.access(dir);
      await fs.mkdir(join(backupRoot, g), { recursive: true });
      await fs.rename(dir, join(backupRoot, g, `${sid}-${stamp}`));
      moved++;
    } catch {
      /* not this group's */
    }
  }
  return moved;
}

/** Absorb one session, then delete its legacy dir — the per-session tail of
 *  the pass. `absorbLegacyRow` ensures the dsh twin (resuming an existing
 *  log, else seeding the checkpoint — blob content inflates from
 *  file-history, which this command never touches), projects the row's
 *  metadata into the log, and the dir removal is the finishing step. Returns
 *  an outcome line. */
async function absorbOne(sid: string, rebuild: boolean): Promise<string> {
  const { sessionDir, readLegacyRow, absorbLegacyRow } = await import('@/services/session/config.js');
  // The raw legacy row (not the log fold — with the host up, getSession on a
  // has-log session folds the log; absorption needs the row's own state).
  const row = await readLegacyRow(sid);
  if (rebuild) {
    // Move the old artifact out of the store first — the fresh-seed below
    // then replays the full checkpoint history (a moved-away log means the
    // resume path finds nothing and seeds; nothing moved = the log was
    // already absent, same outcome).
    const moved = await archiveLogDirs(sid);
    if (moved === 0) console.log(`  ${sid} → no dsh log to rebuild — seeding fresh from the checkpoint`);
  }
  const ok = await absorbLegacyRow(sid, row);
  if (!ok) return 'failed: dsh host unavailable — dir kept for a rerun';
  await rm(sessionDir(sid), { recursive: true, force: true });
  return row
    ? `metadata absorbed${row.title ? ` (title "${row.title}")` : ''}${row.model ? ` (model ${row.model})` : ''} → dir deleted`
    : 'checkpoint history seeded → dir deleted';
}

/** Run the migration pass. Returns the per-session rows so callers can show
 *  the structured result. */
export async function runMigrateSessions(opts: MigrateSessionsOptions): Promise<MigrateRow[]> {
  const { startDshHost, stopDshHost } = await import('@/dsh/host.js');
  const mutating = !!opts.apply || !!opts.rebuild;
  console.log('migrate-sessions — absorb legacy lucky sessions into the dsh store, then delete them');
  console.log("  ⚠ run with Lucky.exe closed (the embedded host's task board holds a process lock)");
  console.log(
    `  mode: ${mutating ? (opts.rebuild ? 'apply + rebuild' : 'apply') : 'dry-run (no writes)'} — deletion happens per absorbed session`
  );
  const rows = await classify(opts);
  for (const r of rows) {
    console.log(`  ${r.sid}${r.title ? ` [${r.title}]` : ''} → ${r.action.toUpperCase()}  ${r.detail}`);
  }
  const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.action]: (acc[r.action] ?? 0) + 1 }), {});
  console.log(
    `  ${rows.length} session(s) — ${
      Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }`
  );

  const needsWork = rows.filter(
    (r) => r.action === 'migrate' || (r.action === 'has-log' && (opts.rebuild || r.checkpoint === 0))
  );
  const partial = rows.filter((r) => r.action === 'has-log' && r.checkpoint > 0 && !opts.rebuild);
  if (rows.length === 0) console.log('  nothing to do');
  else if (!mutating && needsWork.length > 0) {
    console.log(`  dry-run: ${needsWork.length} session(s) would be absorbed + deleted — rerun with --apply`);
    if (partial.length > 0) {
      console.log(`  dry-run: ${partial.length} has-log session(s) keep their dir until --rebuild absorbs the checkpoint`);
    }
  }
  if (mutating && needsWork.length > 0) {
    await startDshHost();
    try {
      for (const r of needsWork) {
        try {
          const outcome = await absorbOne(r.sid, opts.rebuild ?? false);
          console.log(`  ${r.sid} → ${outcome}`);
          if (outcome.startsWith('failed:')) process.exitCode = 1;
        } catch (e) {
          console.log(`  ${r.sid} → failed: ${(e as Error)?.message ?? e}`);
          process.exitCode = 1;
        }
      }
      if (partial.length > 0) {
        console.log(
          `  ${partial.length} has-log session(s) left with checkpoint history — rerun with --rebuild to absorb + delete them`
        );
      }
    } finally {
      await stopDshHost().catch(() => {});
    }
  }
  return rows;
}

// Direct-run dispatch (no commander): no flags = dry-run plan; --apply absorbs
// + deletes; --rebuild also re-seeds partial logs; --session <id> limits the pass.
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const raw = process.argv.slice(2);
  const rebuild = raw.includes('--rebuild');
  await runMigrateSessions({
    ...(!rebuild && { apply: raw.includes('--apply') }),
    rebuild,
    ...(raw.includes('--session') && { session: raw[raw.indexOf('--session') + 1] }),
  });
  // Drain pino's file destination before exiting (same race the head's exit
  // path handles); an emptied loop exits first.
  await new Promise<void>((r) => setTimeout(r, 500).unref());
  process.exit(process.exitCode ?? 0);
}
