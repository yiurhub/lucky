import { errorMessage } from '@lucky/util-core/errors.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { z } from 'zod'
import { atomicWriteJson, backupCorruptConfig } from '@lucky/settings/engine.js'
import type { ShellSettings } from '@lucky/contracts/types.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('settings')

/** Host-owned fields only: the session this shell follows, the backend
 *  origin, window pinning and the pet window's visibility. User preferences
 *  (TTS, voice input, input idle delay) live in each origin's client
 *  storage — this file never shadows them. */
export const SettingsSchema = z
  .object({
    sessionId: z.string().min(1).default('main'),
    /** The backend origin, when this install does not run its own. Unset means
     *  the bundled backend on the configured port — resolved once in `main.ts`
     *  and never stored, so the file cannot disagree with what is in use. */
    baseUrl: z.string().url().optional(),
    alwaysOnTop: z.boolean().default(true),
    /** Pet window visibility chosen from the tray row — restored on next launch. */
    petHidden: z.boolean().default(false),
  })
  .default({})

export const SettingsPatchSchema = z.object({
  sessionId: z.string().min(1).optional(),
  baseUrl: z.string().url().optional(),
  alwaysOnTop: z.boolean().optional(),
  petHidden: z.boolean().optional(),
})

const SETTINGS_DIR = join(homedir(), '.lucky')
const SETTINGS_FILE = join(SETTINGS_DIR, 'live2d-config.json')

function ensureDir(): void {
  if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true })
}

export function loadSettings(): ShellSettings {
  ensureDir()
  if (existsSync(SETTINGS_FILE)) {
    try {
      const raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as Record<string, unknown>
      return SettingsSchema.parse(raw)
    } catch (e: unknown) {
      const msg = e instanceof Error ? errorMessage(e) : String(e)
      log.warn(`live2d-config.json 解析失败，用默认: ${msg}`)
      // Keep the unreadable document beside the defaults instead of letting the
      // self-heal overwrite lose it.
      backupCorruptConfig(SETTINGS_FILE, Date.now())
    }
  }
  const settings = SettingsSchema.parse({})
  saveSettings(settings)
  return settings
}

export function saveSettings(s: ShellSettings): void {
  ensureDir()
  atomicWriteJson(SETTINGS_FILE, s)
}

/**
 * The Zod-parsed default settings object. Used by the IPC `settings:defaults`
 * so the renderer can show "reset to default" affordances without
 * duplicating default values across the two processes. Re-parsed on every
 * call so future schema changes flow through automatically.
 */
export function getDefaultSettings(): ShellSettings {
  return SettingsSchema.parse({})
}
