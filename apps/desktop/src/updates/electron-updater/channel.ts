/** Channel policy applied after electron-updater's channel setter. */
import type { AppUpdater } from 'electron-updater'
import type { DesktopUpdateChannel, DesktopUpdateSource } from '@lucky/contracts/update.js'

/**
 * Select the operator-managed feed while preventing downgrades.
 * @param updater - Updater whose prior operations have settled.
 * @param channel - Selected distribution channel.
 * @param source - Packaged update source; GitHub Releases maps stable to the latest release and nightly to nightly prereleases.
 */
export function selectUpdateChannel(
  updater: AppUpdater,
  channel: DesktopUpdateChannel,
  source: DesktopUpdateSource = 'default',
): void {
  if (source === 'github') {
    // electron-updater's GitHubProvider resolves the stable release from the
    // repository's latest release (`latest.yml`) and the nightly channel from
    // prerelease tags carrying the `nightly` identifier (`nightly.yml`).
    if (channel === 'nightly') {
      updater.channel = 'nightly'
    } else {
      // The 6.x channel setter rejects null while a channel is set, so the
      // stable channel clears the private override directly.
      const internal = updater as object as { _channel: string | null }
      internal._channel = null
    }
    updater.allowDowngrade = false
    updater.allowPrerelease = channel === 'nightly'
    return
  }
  updater.channel = channel
  // The library channel setter enables downgrades.
  updater.allowDowngrade = false
  updater.allowPrerelease = true
}
