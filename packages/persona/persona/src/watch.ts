/** Watch `~/.lucky/characters` for persona edits this process did not make.
 *
 *  `writePersona` announces its own writes, so the watcher exists for the two
 *  paths that have no other notifier: a hand edit on disk, and a write from
 *  another process — the agent tool that edits personas runs inside the dsh
 *  tree. Either way the observable outcome is the same: the cache is dropped
 *  and `PERSONAS_CHANGED` goes on the bus, which the WebSocket bridge relays to
 *  every open window.
 *
 *  The mechanism is dsh's, not a hand-rolled one: chokidar with the option set
 *  its filesystem provider uses for the same shape of tree (`openRootWatcher`
 *  in `@deepseek-ai/dsh-skill-filesystem`) — native watching, `atomic` so the
 *  tmp-write-then-rename a save performs is reported as one change, and
 *  `awaitWriteFinish` so a save in progress is never read half-written. */

import chokidar, { type FSWatcher } from 'chokidar'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import { dispatch, EVENTS } from '@lucky/events'
import { invalidatePersonaCache } from './persona.js'

const CHARS_DIR = join(getLuckyDir(), 'characters')
const PERSONA_FILE = /persona\.json$/

/** dsh's own defaults for its watch roots; the atomic write's tmp file never
 *  ends in `persona.json`, so the tail is the whole name test. */
const STABILITY_THRESHOLD_MS = 200
const POLL_INTERVAL_MS = 100

let watcher: FSWatcher | null = null

/** Start watching `~/.lucky/characters`. Called once the directory exists —
 *  the boot path deliberately writes nothing on a fresh install, so the
 *  watcher comes up with the first persona rather than with the process.
 *  Idempotent: a second watcher would double every announcement. */
export function startPersonaWatch(): void {
  if (watcher !== null) return
  const next = chokidar.watch(CHARS_DIR, {
    persistent: true,
    ignoreInitial: true,
    depth: 1,
    followSymlinks: true,
    atomic: true,
    awaitWriteFinish: { stabilityThreshold: STABILITY_THRESHOLD_MS, pollInterval: POLL_INTERVAL_MS },
    usePolling: false,
    interval: POLL_INTERVAL_MS,
  })
  watcher = next

  const announce = (path: string): void => {
    if (!PERSONA_FILE.test(path)) return
    invalidatePersonaCache()
    dispatch(EVENTS.PERSONAS_CHANGED)
  }
  next.on('add', announce)
  next.on('change', announce)
  next.on('unlink', announce)
  next.on('error', () => {
    // A filesystem the native watcher cannot serve ends the watch. Writes still
    // announce themselves through `writePersona`, so this degrades to the
    // in-process path rather than losing persona updates entirely.
    void next.close()
    if (watcher === next) watcher = null
  })
}
