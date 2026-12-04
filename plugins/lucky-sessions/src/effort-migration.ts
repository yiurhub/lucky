/** Structural face of the storage-domain facility (dsh types it generically). */
interface DomainFacilityFace {
  open(s: unknown): Promise<{
    table(n: string): { entries(): IterableIterator<[string, { level: string }]> }
    close(): Promise<void>
  }>
}

/** One-shot migration of the removed @lucky/dsh-effort plugin's storage
 *  domain (`lucky_effort`, ~/.dsh/storages/lucky_effort.json) into the
 *  dsh-native home: a request/header binding row per session that still
 *  carries an explicit level. The domain spec is replicated verbatim so the
 *  load-time schema validation accepts the legacy rows. The medium is
 *  unlinked only after every row migrated — a failed write keeps the file
 *  for a retry on the next boot (no silent data drop). */
import { access, rm } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { z as zz } from 'zod/v4'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('effort-migration')

const LEGACY_UNIT = join(homedir(), '.dsh', 'storages', 'lucky_effort.json')

const effortDomainSpec = defineDomain({
  name: 'lucky_effort',
  version: 1,
  tables: {
    sessions: domainTable<string, { level: 'low' | 'medium' | 'high' | 'max' }>(
      zz.object({ level: zz.enum(['low', 'medium', 'high', 'max']) }) as never,
    ),
  },
})

/** Fold every stored explicit level onto its session's log, then drop the
 *  domain. No-op once the unit file is gone. */
export async function migrateEffortDomain(): Promise<void> {
  try {
    await access(LEGACY_UNIT)
  } catch {
    return // nothing to migrate (fresh install or already migrated)
  }
  const { isAgentRuntimeReady, getAgentContext } = await import('@lucky/agent-runtime')
  if (!isAgentRuntimeReady()) return
  try {
    const ctx = await getAgentContext()
    const facility = (ctx as unknown as { storageDomain?: DomainFacilityFace }).storageDomain
    if (!facility) return
    const domain = await facility.open(effortDomainSpec)
    try {
      const { getSession, setSessionEffort } = await import('@lucky/dsh-core/session-config.js')
      for (const [sid, row] of domain.table('sessions').entries()) {
        // A session the store no longer knows, or a legacy level the bound
        // model does not support (the old vocabulary was lucky-invented), is
        // dead data — dropped, not a failure (it would otherwise block the
        // unit's removal forever).
        if (!(await getSession(sid))) continue
        if (!(await setSessionEffort(sid, row.level))) {
          log.info({ sid, level: row.level }, 'effort migration row dropped')
        }
      }
    } finally {
      await domain.close()
    }
    await rm(LEGACY_UNIT, { force: true })
    log.info('lucky_effort domain migrated to request/header bindings and removed')
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'lucky_effort domain migration failed — kept for retry')
  }
}
