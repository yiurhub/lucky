/** Channel selection storage over the shared shell settings document
 *  (`userData/desktop/settings.json`); unknown fields survive a save. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { DesktopUpdateChannel } from '@lucky/contracts/update.js'

/** Current shell settings document generation. */
export const DESKTOP_SETTINGS_VERSION = '1' as const

/** Config generation reported on feed metadata requests; 0 denotes missing or invalid settings. */
export type DesktopUpdateConfigVersion = '0' | typeof DESKTOP_SETTINGS_VERSION

const channelSchema = z.enum(['nightly', 'stable'])
const documentSchema = z.object({
  version: z.literal(DESKTOP_SETTINGS_VERSION).optional(),
  updates: z.object({ channel: channelSchema.optional() }).passthrough().optional(),
}).passthrough()

/** Validation failure without exposing document contents. */
export class DesktopSettingsFileError extends Error {
  constructor(readonly kind: 'read' | 'invalid' | 'write', readonly path: string, cause?: unknown) {
    super(`desktop settings: ${kind}: ${path}`, cause === undefined ? undefined : { cause })
  }
}

/** Validated channel selection; `unlocked` is dsh's channel-source fact and is true once the operator saved a selection. */
export type DesktopUpdateSettingsResult =
  | { kind: 'ready'; channel: DesktopUpdateChannel; unlocked: boolean; configVersion: DesktopUpdateConfigVersion }
  | { kind: 'error'; error: DesktopSettingsFileError }

/** Read and save the operator's update channel, preserving other shell settings fields. */
export class DesktopUpdateSettings {
  readonly path: string

  constructor(userData: string, private readonly defaultChannel: DesktopUpdateChannel = 'nightly') {
    this.path = join(userData, 'desktop', 'settings.json')
  }

  load(): DesktopUpdateSettingsResult {
    if (!existsSync(this.path)) return { kind: 'ready', channel: this.defaultChannel, unlocked: false, configVersion: '0' }
    let raw: string
    try {
      raw = readFileSync(this.path, 'utf8')
    } catch (error) {
      return { kind: 'error', error: new DesktopSettingsFileError('read', this.path, error) }
    }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch (error) {
      return { kind: 'error', error: new DesktopSettingsFileError('invalid', this.path, error) }
    }
    const parsed = documentSchema.safeParse(value)
    if (!parsed.success) return { kind: 'error', error: new DesktopSettingsFileError('invalid', this.path, parsed.error) }
    const channel = parsed.data.updates?.channel ?? this.defaultChannel
    return { kind: 'ready', channel, unlocked: true, configVersion: DESKTOP_SETTINGS_VERSION }
  }

  save(channel: DesktopUpdateChannel): void {
    let current: Record<string, unknown> = {}
    if (existsSync(this.path)) {
      try {
        const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
      } catch {
        current = {}
      }
    }
    const previousUpdates = typeof current.updates === 'object' && current.updates !== null && !Array.isArray(current.updates)
      ? current.updates as Record<string, unknown>
      : {}
    const document = {
      ...current,
      version: DESKTOP_SETTINGS_VERSION,
      updates: { ...previousUpdates, channel },
    }
    const tmp = `${this.path}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(tmp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
      renameSync(tmp, this.path)
    } catch (error) {
      throw new DesktopSettingsFileError('write', this.path, error)
    }
  }
}
