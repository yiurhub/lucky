/** Resolve the update channel sealed into the installed application manifest.
 *  Older manifests retain their existing nightly behavior. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { DesktopUpdateChannel } from '@lucky/contracts/update.js'

/**
 * Read the packaged channel.
 * @returns The validated channel; invalid explicit values reject.
 */
export function packagedUpdateChannel(): DesktopUpdateChannel {
  const manifest = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as {
    luckyDesktopUpdateChannel?: unknown
  }
  if (manifest.luckyDesktopUpdateChannel === undefined) return 'nightly'
  if (manifest.luckyDesktopUpdateChannel === 'nightly' || manifest.luckyDesktopUpdateChannel === 'stable') {
    return manifest.luckyDesktopUpdateChannel
  }
  throw new Error('desktop update: invalid packaged channel')
}
