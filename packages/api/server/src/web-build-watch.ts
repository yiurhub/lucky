/** The served document's rebuild signal — lucky's counterpart of dsh's client
 *  HMR poll (`@deepseek-ai/dsh-client-hmr`): the side that serves the web tree
 *  watches what it serves and announces a rebuild on the bus, which the event
 *  socket carries to every window. The document IS the signature — vite
 *  re-hashes its asset names on every build, so a changed index.html means a
 *  changed bundle behind it.
 *
 *  Stat-polling by design, dsh's own reason: a network mount delivers no
 *  filesystem events, and every shell must see the same rebuild.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { bus } from '@lucky/events'
import createLogger from '@lucky/util-core/logger.js'
import { webDistRoot } from './routes/core/web.js'

const log = createLogger('web-build-watch')

/** dsh's own interval (`client-hmr`'s `pollIntervalMs`). */
const POLL_MS = 500

/** The change signature of one built document — mtime, ctime and size, dsh's
 *  own identity for a served bundle (`dsh-client-hmr`'s `bundleStat`): a
 *  writer that restores the same content still moves ctime, so a rebuild is
 *  never missed and a restart over unchanged artifacts is never mistaken for
 *  one. Null when the file is not there (a tree that was never built, or a
 *  stat race mid-write) — not a change, nothing to announce. */
export async function documentSignature(file: string): Promise<string | null> {
  const stats = await stat(file).catch(() => null)
  return stats === null
    ? null
    : `${String(stats.mtimeMs)}:${String(stats.ctimeMs)}:${String(stats.size)}`
}

/** Watch the built document and announce `dev:rebuilt` once per change.
 *  Always on: a packaged run serves a tree that never changes, so the poll
 *  stays a stat. */
export function watchWebBuild(): void {
  const document = join(webDistRoot(), 'index.html')
  let last: string | null | undefined
  const timer = setInterval(() => {
    void documentSignature(document).then((signature) => {
      // The first observation is the baseline, never a rebuild.
      if (signature === null || signature === last) {
        last = signature
        return
      }
      if (last !== undefined) {
        log.info({ document }, 'web build changed — announcing a reload')
        bus.emit('dev:rebuilt', { at: Date.now() })
      }
      last = signature
    })
  }, POLL_MS)
  // The poll must never hold the process open.
  timer.unref()
}
