/** The operator's update channel, stored in the shell settings document
 *  (`userData/desktop/settings.json`) so it survives installations. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import type { DesktopUpdateChannel } from '@lucky/contracts/update.js'

function settingsPath(): string {
  return join(app.getPath('userData'), 'desktop', 'settings.json')
}

/**
 * Read the saved channel.
 * @param fallback - Packaged default when no valid selection exists.
 * @returns The saved channel or the fallback.
 */
export function loadUpdateChannel(fallback: DesktopUpdateChannel): DesktopUpdateChannel {
  try {
    const raw = JSON.parse(readFileSync(settingsPath(), 'utf8')) as { updates?: { channel?: unknown } }
    const channel = raw.updates?.channel
    return channel === 'nightly' || channel === 'stable' ? channel : fallback
  } catch {
    return fallback
  }
}

/**
 * Save a validated selection, preserving every other field.
 * @param channel - Selected channel.
 */
export function saveUpdateChannel(channel: DesktopUpdateChannel): void {
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  let current: Record<string, unknown> = {}
  if (existsSync(path)) {
    try {
      current = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    } catch {
      current = {}
    }
  }
  const updates = typeof current.updates === 'object' && current.updates !== null
    ? current.updates as Record<string, unknown>
    : {}
  const tmp = `${path}.tmp`
  writeFileSync(tmp, `${JSON.stringify({ ...current, updates: { ...updates, channel } }, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}
