/** Resolve the update channel sealed into the installed application manifest.
 *  Older manifests retain their existing nightly behavior. */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { DesktopUpdateChannel, DesktopUpdateSource } from '@lucky/contracts/update.js'

/**
 * Read the packaged channel.
 * @returns The validated channel; invalid explicit values reject.
 */
interface PackagedUpdateManifest {
  luckyDesktopUpdateChannel?: unknown
  luckyDesktopUpdateSource?: unknown
}

function readPackagedUpdateManifest(): PackagedUpdateManifest {
  return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as PackagedUpdateManifest
}

export function packagedUpdateChannel(): DesktopUpdateChannel {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateChannel === undefined) return 'nightly'
  if (manifest.luckyDesktopUpdateChannel === 'nightly' || manifest.luckyDesktopUpdateChannel === 'stable') {
    return manifest.luckyDesktopUpdateChannel
  }
  throw new Error('desktop update: invalid packaged channel')
}

/** Resolve the packaged update source (`default` server feed or `github` Releases).
 *  Older manifests retain the existing server-feed behavior. */
export function packagedUpdateSource(): DesktopUpdateSource {
  const manifest = readPackagedUpdateManifest()
  if (manifest.luckyDesktopUpdateSource === undefined) return 'default'
  if (manifest.luckyDesktopUpdateSource === 'default' || manifest.luckyDesktopUpdateSource === 'github') {
    return manifest.luckyDesktopUpdateSource
  }
  throw new Error('desktop update: invalid packaged source')
}
