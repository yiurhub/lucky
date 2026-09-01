/** `lucky migrate-sessions` — absorb legacy checkpoint-only sessions into the
 *  dsh store (the transcript's source of truth).
 *
 *  Three classes of session, classified per id:
 *   ① checkpoint only (non-empty) → seed a fresh dsh log + announce + flush;
 *   ② dsh log already present (projection-era partial transcript) → report
 *      only by default — the log is append-only, so the missing prefix cannot
 *      be spliced in; `--rebuild` archives the old log and re-seeds the full
 *      checkpoint history (turn numbering restarts, content complete);
 *   ③ no usable checkpoint → nothing to migrate.
 *  The lucky sources (~/.lucky) are read-only here — only the dsh store gains
 *  logs. Run with Lucky.exe closed: the embedded host's task board holds a
 *  process lock and a second host cannot boot alongside it. */
import { readdir } from 'fs/promises';
import { join } from 'path';
import { Command } from 'commander';

export interface MigrateSessionsOptions {
  dryRun?: boolean;
  apply?: boolean;
  rebuild?: boolean;
  session?: string;
}

/** One session's classification + outcome line. */
interface MigrateRow {
  sid: string;
  action: 'migrate' | 'has-log' | 'skip' | 'done';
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

/** Classify every legacy session dir (no host needed): checkpoint messages
 *  gate seeding exactly like `legacySeedEvents`' own empty gate, the dsh-log
 *  walk splits seed-fresh from report-only, and the migrations mark splits
 *  "todo" from "already absorbed". */
async function classify(opts: MigrateSessionsOptions): Promise<MigrateRow[]> {
  const [{ SESSIONS_DIR }, { readLatestCheckpoint }, { getSession }, { isSessionMigrated }] = await Promise.all([
    import('@/services/session/config.js'),
    import('@/agents/checkpoint/index.js'),
    import('@/services/session/config.js'),
    import('@/dsh/migrations.js'),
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
    const cwd = stored?.config.cwd;
    const raw = readLatestCheckpoint(sid)?.checkpoint?.channel_values?.messages;
    const seeded = Array.isArray(raw) && raw.length > 0;
    let action: MigrateRow['action'];
    let detail: string;
    if (logSids.has(sid)) {
      action = 'has-log';
      detail =
        'dsh log already present (projection-era transcript may be partial) — `--rebuild` re-seeds the full checkpoint history';
    } else if (seeded) {
      action = 'migrate';
      detail = `checkpoint ${raw.length} msgs, no dsh log${cwd ? `, cwd=${cwd}` : ''}`;
    } else if (await isSessionMigrated(sid)) {
      action = 'done';
      detail = 'migration already recorded, no log and no checkpoint to seed';
    } else {
      action = 'skip';
      detail = 'no usable checkpoint (empty or absent)';
    }
    rows.push({ sid, action, detail, title });
  }
  return rows;
}

/** Seed one session's checkpoint history into a fresh dsh log. The call shape
 *  mirrors ensureLuckyAgent's fresh branch (prepare → enter → announce →
 *  flush) minus the agent registration: a migration is data work, the twin
 *  map and LuckyAgent belong to the server process. */
async function seedOne(sid: string): Promise<string> {
  const [{ getDshContext }, { legacySeedEvents }, { SessionId }, { getSession }, { markSessionMigrated }] =
    await Promise.all([
      import('@/dsh/host.js'),
      import('@/dsh/read.js'),
      import('@deepseek-ai/dsh-session'),
      import('@/services/session/config.js'),
      import('@/dsh/migrations.js'),
    ]);
  const ctx = await getDshContext();
  if (ctx.sessions.get(SessionId(sid)))
    {return 'failed: a live dsh session with this id already exists (host adopted it) — run with Lucky.exe closed';}
  const seed = await legacySeedEvents(sid);
  if (seed.length === 0) return 'failed: checkpoint produced no seedable events';
  const cwd = (await getSession(sid))?.config.cwd;
  const prepared = ctx.sessions.prepare(SessionId(sid), {
    seed,
    meta: { ...(cwd ? { cwd } : {}), seedLength: seed.length },
  });
  const detach = ctx.sessions.enter(prepared);
  void detach;
  try {
    ctx.sessions.announce(prepared);
  } catch (e) {
    return `failed: announce — ${(e as Error)?.message ?? e}`;
  }
  const participated = await ctx.sessions.flush(prepared);
  await markSessionMigrated(sid);
  return `seeded ${seed.length} seed events (flush participated: ${participated})`;
}

/** Move a sid's on-disk log dirs OUT of the sessions root —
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

/** Re-seed a projection-era log: the old artifact moves out of the store, then
 *  the full checkpoint history seeds into a fresh log. No `archiveSession` —
 *  the moved-out log needs no registry entry, and a stale archivedSessionIds
 *  row could suppress the rebuilt same-id session from the sidebar. */
async function rebuildOne(sid: string): Promise<string> {
  await archiveLogDirs(sid);
  return seedOne(sid);
}

/** Run the migration pass. Returns the per-session rows so the commander
 *  wrapper only formats output (and the probe can assert on the result). */
export async function runMigrateSessions(opts: MigrateSessionsOptions): Promise<MigrateRow[]> {
  const { startDshHost, stopDshHost } = await import('@/dsh/host.js');
  const mutating = !!opts.apply || !!opts.rebuild;
  console.log('migrate-sessions — absorb legacy lucky sessions into the dsh store');
  console.log("  ⚠ run with Lucky.exe closed (the embedded host's task board holds a process lock)");
  console.log(
    `  mode: ${mutating ? (opts.rebuild ? 'apply + rebuild' : 'apply') : 'dry-run (no writes)'} — lucky sources stay read-only`
  );
  const rows = await classify(opts);
  for (const r of rows)
    {console.log(`  ${r.sid}${r.title ? ` [${r.title}]` : ''} → ${r.action.toUpperCase()}  ${r.detail}`);}
  const counts = rows.reduce<Record<string, number>>(
    (acc, r) => ({ ...acc, [r.action]: (acc[r.action] ?? 0) + 1 }),
    {}
  );
  console.log(
    `  ${rows.length} session(s) — ${
      Object.entries(counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none'
    }`
  );

  const needsWork = rows.filter((r) => r.action === 'migrate' || (r.action === 'has-log' && opts.rebuild));
  if (rows.length === 0) console.log('  nothing to do');
  else if (!mutating && needsWork.length > 0)
    {console.log(
      `  dry-run: ${needsWork.length} session(s) would be seeded — rerun with --apply (add --rebuild to re-seed partial logs)`
    );}
  if (mutating && needsWork.length > 0) {
    await startDshHost();
    try {
      for (const r of needsWork) {
        try {
          const outcome = r.action === 'has-log' ? await rebuildOne(r.sid) : await seedOne(r.sid);
          console.log(`  ${r.sid} → ${outcome}`);
          if (outcome.startsWith('failed:')) process.exitCode = 1;
        } catch (e) {
          console.log(`  ${r.sid} → failed: ${(e as Error)?.message ?? e}`);
          process.exitCode = 1;
        }
      }
    } finally {
      await stopDshHost().catch(() => {});
    }
  }
  return rows;
}

export function createMigrateSessionsCommand(): Command {
  const cmd = new Command('migrate-sessions');
  cmd.description('Absorb legacy checkpoint-only sessions into the dsh store (default: dry-run plan)');
  cmd.option('--dry-run', 'print the plan only (default when no apply flag is given)', false);
  cmd.option('--apply', 'seed checkpoint-only sessions into fresh dsh logs', false);
  cmd.option(
    '--rebuild',
    "archive a session's existing dsh log and re-seed the full checkpoint history (implies --apply)",
    false
  );
  cmd.option('--session <id>', 'limit the pass to one session id');
  cmd.action(async (opts: MigrateSessionsOptions) => {
    await runMigrateSessions(opts);
  });
  return cmd;
}
