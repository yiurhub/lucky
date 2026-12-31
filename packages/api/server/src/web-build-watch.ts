/** Host transport for the served client artifacts — lucky's counterpart of
 *  dsh's `client-hmr` (`@deepseek-ai/dsh-client-hmr`): one interval stat-polls
 *  every artifact the server serves — each installed plugin's client bundle
 *  row and the built `@lucky/web` document — and publishes `rebuilt` frames
 *  (`plugins:rebuilt`, `{ id, rev }`, dsh's rebuilt-frame shape) on the bus,
 *  which the event socket carries to every window. A rebuilt plugin frame
 *  swaps that single entry; a rebuilt document frame reloads the page (the
 *  built-in plugins are compiled into the document build).
 *
 *  Stat-polling by design, dsh's own reason: a network mount delivers no
 *  filesystem events, and every shell must see the same rebuild. Revisions are
 *  dsh's artifact revision (mtime/ctime/size hash), never a content hash.
 */
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { bus } from '@lucky/events'
import createLogger from '@lucky/util-core/logger.js'
import { artifactRevision, listPlugins } from '@lucky/plugin-manager'
import { SHELL_ARTIFACT_ID } from '@lucky/contracts/client-plugins.js'
import { webDistRoot } from './routes/core/web.js'

const log = createLogger('web-build-watch')

/** dsh client-hmr's default poll interval; a packaged install serves an
 *  immutable tree, so the poll backs off to hourly like dsh's `client-hmr` row. */
const POLL_MS = process.env.LUCKY_PACKAGED === '1' ? 3_600_000 : 500

interface ArtifactStat {
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly size: number
  readonly rev: string
}

interface WatchedArtifact {
  readonly path: string
  mtimeMs: number
  ctimeMs: number
  size: number
  /** A read or stat failed; retry on the next poll instead of comparing. */
  dirty: boolean
}

/** Snapshot the served artifact metadata that drives reloads. */
function bundleStat(path: string): ArtifactStat {
  const stat = statSync(path)
  return {
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    rev: artifactRevision(stat),
  }
}

/** Whether the artifact metadata is unchanged since its last publication. */
function sameBundleStat(current: ArtifactStat, watch: WatchedArtifact): boolean {
  return current.mtimeMs === watch.mtimeMs
    && current.ctimeMs === watch.ctimeMs
    && current.size === watch.size
}

/** Revision of one served artifact, or null when it is missing (a tree that
 *  was never built, or a stat race mid-write). */
export function artifactSignature(path: string): string | null {
  try {
    return bundleStat(path).rev
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(error)
    return null
  }
}

const watched = new Map<string, WatchedArtifact>()
let documentWatch: WatchedArtifact | null = null

/** Record the artifact's new baseline and announce its rebuilt frame. */
function publish(id: string, watch: WatchedArtifact, current: ArtifactStat): void {
  watch.mtimeMs = current.mtimeMs
  watch.ctimeMs = current.ctimeMs
  watch.size = current.size
  watch.dirty = false
  log.info({ id, rev: current.rev }, 'client artifact rebuilt — announcing reload')
  bus.emit('plugins:rebuilt', { id, rev: current.rev })
}

/** Install a watch for one plugin bundle row; a write between the graph
 *  publication and this watch already moved the rev, so publish it at once. */
function watchPluginRow(id: string, path: string, baselineRev: string): void {
  const watch: WatchedArtifact = { path, mtimeMs: 0, ctimeMs: 0, size: 0, dirty: false }
  watched.set(id, watch)
  let current: ArtifactStat
  try {
    current = bundleStat(path)
  } catch (error) {
    watch.dirty = true
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(error)
    return
  }
  if (current.rev !== baselineRev) {
    publish(id, watch, current)
    return
  }
  watch.mtimeMs = current.mtimeMs
  watch.ctimeMs = current.ctimeMs
  watch.size = current.size
}

/** The first observation of the document is the baseline, never a rebuild. */
function watchDocument(path: string): WatchedArtifact {
  const watch: WatchedArtifact = { path, mtimeMs: 0, ctimeMs: 0, size: 0, dirty: false }
  try {
    const current = bundleStat(path)
    watch.mtimeMs = current.mtimeMs
    watch.ctimeMs = current.ctimeMs
    watch.size = current.size
  } catch (error) {
    watch.dirty = true
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(error)
  }
  return watch
}

/** Diff the watch set against the current plugin graph: drop watches for
 *  removed rows (or rows whose bundle path moved), add watches for new rows. */
function syncWatches(): void {
  const rows = new Map<string, { path: string; rev: string }>()
  for (const plugin of listPlugins()) {
    if (plugin.file !== undefined && plugin.clientRev !== undefined) {
      rows.set(plugin.id, { path: plugin.file, rev: plugin.clientRev })
    }
  }
  for (const [id, watch] of watched) {
    if (rows.get(id)?.path === watch.path) continue
    watched.delete(id)
  }
  for (const [id, row] of rows) {
    if (!watched.has(id)) watchPluginRow(id, row.path, row.rev)
  }
}

function pollArtifact(id: string, watch: WatchedArtifact): void {
  let current: ArtifactStat
  try {
    current = bundleStat(watch.path)
  } catch (error) {
    watch.dirty = true
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(error)
    return
  }
  if (!watch.dirty && sameBundleStat(current, watch)) return
  // Stat-before-publication preserves a detectable older baseline for writes
  // that land during the read (dsh client-hmr's poll rule).
  publish(id, watch, current)
}

function pollWatches(): void {
  for (const [id, watch] of watched) pollArtifact(id, watch)
  if (documentWatch !== null) pollArtifact(SHELL_ARTIFACT_ID, documentWatch)
}

/** Watch the served client artifacts and announce `plugins:rebuilt` once per
 *  change. Always on: a packaged run serves a tree that never changes, so the
 *  poll stays a stat. */
export function watchWebBuild(): void {
  documentWatch = watchDocument(join(webDistRoot(), 'index.html'))
  syncWatches()
  bus.on('plugins:changed', syncWatches)
  const timer = setInterval(pollWatches, POLL_MS)
  // The poll must never hold the process open.
  timer.unref()
}
