/** Resolve the update channel sealed into the installed application manifest.
 *  Older manifests retain their existing nightly behavior. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { DesktopUpdateChannel, DesktopUpdateSource } from '@lucky/contracts/update.js'

/** Update configuration fields embedded in the packaged application manifest. */
interface PackagedUpdateManifest {
  luckyDesktopUpdateChannel?: unknown
  luckyDesktopUpdateSource?: unknown
}

function readPackagedUpdateManifest(): PackagedUpdateManifest {
  return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as PackagedUpdateManifest
}

/**
 * Read the packaged update channel.
 * @returns The validated channel; invalid explicit values reject.
 */
export function packagedUpdateChannel(): DesktopUpdateChannel {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateChannel === undefined) return 'nightly'
  if (manifest.luckyDesktopUpdateChannel === 'nightly' || manifest.luckyDesktopUpdateChannel === 'stable') {
    return manifest.luckyDesktopUpdateChannel
  }
  throw new Error('desktop update: invalid packaged channel')
}

/**
 * Read the packaged update source (`default` server feed or `github` Releases).
 * @returns The validated source; manifests without a source keep the server feed.
 */
export function packagedUpdateSource(): DesktopUpdateSource {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateSource === undefined) return 'default'
  if (manifest.luckyDesktopUpdateSource === 'default' || manifest.luckyDesktopUpdateSource === 'github') {
    return manifest.luckyDesktopUpdateSource
  }
  throw new Error('desktop update: invalid packaged source')
}
