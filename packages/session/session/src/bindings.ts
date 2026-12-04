/** Session-keyed config cleanup: lucky's persona bindings and list UI state
 *  are keyed by session id, so a session the engine no longer holds must not
 *  leave its entries behind for a recreated id to inherit. */

import { loadConfig, writeConfig, reloadConfig } from '@lucky/settings/store.js'
import logger from '@lucky/util-core/logger.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('session-bindings')

/** One session-keyed map with every entry whose id `keep` rejects dropped. */
export const pruneSessionKeys = <T>(map: Record<string, T> | undefined, keep: (id: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(map ?? {}).filter(([id]) => keep(id)))

/** Drop every binding whose session no longer exists — the sweep for entries
 *  an unannounced removal leaves behind. The caller passes the live ids; an
 *  empty keep-set is refused so a failed read cannot wipe existing bindings. */
export function forgetMissingSessions(live: Iterable<string>): number {
  try {
    const keep = new Set(live)
    if (keep.size === 0) return 0
    const cfg = loadConfig()
    const stale = Object.keys(cfg.personas ?? {}).filter(id => !keep.has(id))
    const metaStale = Object.keys(cfg.sessionMeta ?? {}).filter(id => !keep.has(id))
    if (stale.length === 0 && metaStale.length === 0) return 0
    writeConfig({
      ...cfg,
      personas: pruneSessionKeys(cfg.personas, id => keep.has(id)),
      sessionMeta: pruneSessionKeys(cfg.sessionMeta, id => keep.has(id)),
    })
    reloadConfig()
    log.info({ personas: stale.length, sessionMeta: metaStale.length }, 'dropped bindings for sessions that no longer exist')
    return stale.length + metaStale.length
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'session config sweep failed')
    return 0
  }
}
