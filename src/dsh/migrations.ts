/** Migration bookkeeping over the dsh storage hub.
 *
 *  A second lucky-owned domain, name-spaced apart from kv.ts's `lucky` domain
 *  on purpose: storage-domain rejects a medium stamped with a foreign version
 *  at open, so growing the existing domain's table set would force a version
 *  bump (and a data migration) on hot session metadata. One `migrations`
 *  table keyed by session id marks the sids a one-shot migration already
 *  absorbed; `null` on every failure so callers degrade to re-detection. */
import { z } from 'zod';
import {
  defineDomain,
  domainTable,
  type Domain,
  type DomainTableSpec,
  type KvTable,
} from '@deepseek-ai/dsh-storage-domain';
import { getDshContext, isDshHostReady } from './host.js';
import logger from '@/utils/logger.js';

const log = logger('dsh-migrations');

const migrationMarkSchema = z.object({ migratedAt: z.number() });
type MigrationMark = z.infer<typeof migrationMarkSchema>;

/** Same boundary cast as the `lucky` domain: storage-domain only calls
 *  `parse`/`safeParse` on the schema, and zod v3 (lucky's major) shares those
 *  with the zod v4 the package is built against. */
const migrationsSpec: DomainTableSpec<string, MigrationMark> = {
  valueSchema: migrationMarkSchema as unknown as DomainTableSpec<string, MigrationMark>['valueSchema'],
};

const migrationsDomainSpec = defineDomain({
  // UNIT_NAME_RE allows only [a-z][a-z0-9_]* — no hyphens.
  name: 'lucky_migrations',
  version: 1,
  tables: {
    migrations: domainTable(migrationsSpec.valueSchema),
  },
});

let cached: Promise<Domain<typeof migrationsDomainSpec> | null> | null = null;
/** The host boot the cached domain was opened against — the Symbol.for bridge
 *  mints a fresh host promise every stop/start cycle, so an identity mismatch
 *  means the handle belongs to a disposed host and reads see empty data. */
let cachedBoot: unknown;

function currentBoot(): unknown {
  const g = (globalThis as Record<symbol, { cachedHost?: unknown } | undefined>)[Symbol.for('lucky.dshHost')];
  return g?.cachedHost;
}

async function openDomain(): Promise<Domain<typeof migrationsDomainSpec> | null> {
  const boot = currentBoot();
  if (cached && cachedBoot === boot) return cached;
  cachedBoot = boot;
  if (!isDshHostReady()) {
    cached = null;
    return null;
  }
  if (!cached) {
    cached = (async () => {
      try {
        const ctx = await getDshContext();
        return await ctx.storageDomain.open(migrationsDomainSpec);
      } catch (e) {
        log.warn({ err: (e as Error)?.message }, 'lucky_migrations domain open failed');
        cached = null;
        return null;
      }
    })();
  }
  return cached;
}

async function table(): Promise<KvTable<string, MigrationMark> | null> {
  const domain = await openDomain();
  if (!domain) return null;
  try {
    return domain.table('migrations');
  } catch (e) {
    log.warn({ err: (e as Error)?.message }, 'migrations table unreadable');
    cached = null;
    return null;
  }
}

/** Whether a migration already recorded `sid`. `false` when the host is down
 *  (the caller then falls back to structural re-detection). */
export async function isSessionMigrated(sid: string): Promise<boolean> {
  try {
    return (await table())?.get(sid) !== undefined;
  } catch {
    return false;
  }
}

/** Record `sid` as absorbed by a migration. Best-effort: a failed mark only
 *  costs a redundant re-detection on the next run, never data. */
export async function markSessionMigrated(sid: string): Promise<void> {
  try {
    await (await table())?.put(sid, { migratedAt: Date.now() });
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'migration mark write failed');
  }
}
