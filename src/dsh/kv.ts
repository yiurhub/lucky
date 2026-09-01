/** Lucky domain KV over the dsh storage hub (`ctx.storageDomain`).
 *
 *  Lucky-scoped session metadata (the former session.json body) lives as one
 *  record per session id in the `lucky` domain's `sessions` table, served from
 *  the same JSON backend dsh-workspace uses. Opens lazily and caches the
 *  handle: the host not being ready (or any open failure) yields `null` so
 *  every caller keeps its legacy session.json path working. */
import {
  defineDomain,
  domainTable,
  type Domain,
  type DomainTableSpec,
  type KvTable,
} from '@deepseek-ai/dsh-storage-domain';
import { getDshContext, isDshHostReady } from './host.js';
import { SessionConfigSchema, type SessionConfig } from '@/services/session/types.js';
import logger from '@/utils/logger.js';

const log = logger('dsh-kv');

/** The domain declaration: one `sessions` table keyed by session id. The
 *  value schema is lucky's own SessionConfigSchema — storage-domain only calls
 *  `parse`/`safeParse` on it, which zod v3 (lucky's major) shares with the
 *  zod v4 the package is built against, so the schema crosses the boundary
 *  through a structural cast. */
const sessionsSpec: DomainTableSpec<string, SessionConfig> = {
  valueSchema: SessionConfigSchema as unknown as DomainTableSpec<string, SessionConfig>['valueSchema'],
};
const luckyDomainSpec = defineDomain({
  name: 'lucky',
  version: 1,
  tables: {
    sessions: domainTable(sessionsSpec.valueSchema),
  },
});

let cached: Promise<Domain<typeof luckyDomainSpec> | null> | null = null;

/** The host boot the cached domain was opened against. The Symbol.for host
 *  bridge mints a fresh `cachedHost` promise every stop/start cycle, so an
 *  identity mismatch means the handle belongs to a disposed host and every
 *  read silently sees empty data — reopen against the live boot instead. */
let cachedBoot: unknown;

function currentBoot(): unknown {
  const g = (globalThis as Record<symbol, { cachedHost?: unknown } | undefined>)[Symbol.for('lucky.dshHost')];
  return g?.cachedHost;
}

/** Open (once per host boot) and return the lucky domain, or `null` when the
 *  host is down. Only a successful open is cached: a host-down call must not
 *  poison the handle for the whole process (the host boots lazily, later than
 *  the first session read), and a failed open clears the cache so the next
 *  call retries. */
export async function getLuckyDomain(): Promise<Domain<typeof luckyDomainSpec> | null> {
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
        return await ctx.storageDomain.open(luckyDomainSpec);
      } catch (e) {
        log.warn({ err: (e as Error)?.message }, 'lucky domain open failed — session metadata stays on session.json');
        cached = null;
        return null;
      }
    })();
  }
  return cached;
}

/** The `sessions` table handle, or `null` when the host is down. A domain that
 *  started rejecting reads (host stopped under us) also reads as `null` so
 *  callers fall back instead of throwing. */
export async function getLuckySessionsTable(): Promise<KvTable<string, SessionConfig> | null> {
  const domain = await getLuckyDomain();
  if (!domain) return null;
  try {
    const table = domain.table('sessions');
    // A domain closed under us (host stop) rejects reads — probe once so the
    // caller sees `null` instead of a throwing handle.
    void table.get('');
    return table;
  } catch (e) {
    log.warn({ err: (e as Error)?.message }, 'lucky domain unreadable — falling back to session.json');
    cached = null;
    return null;
  }
}
