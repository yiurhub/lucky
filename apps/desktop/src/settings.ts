import { errorMessage } from '@lucky/util-core/errors.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { z } from 'zod'
import type { Settings } from '@lucky/contracts/types.js'
import { CHAT_INPUT_DEFAULTS, TTS_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import { getApiPort } from '@lucky/settings/store.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('settings')

export const SettingsSchema = z
  .object({
    sessionId: z.string().min(1).default('main'),
    // The origin for a machine that has never chosen one: the port comes from
    // the settings store — the same read the backend itself obeys, so a changed
    // `config.api.port` cannot leave the shell probing a port nobody binds,
    // starting a second backend and then reaching neither.
    apiBaseUrl: z.string().url().default(() => `http://127.0.0.1:${getApiPort()}`),
    remoteBaseUrl: z.string().url().optional(),
    /** Where the Live2D model *bytes* come from. `remote` keeps the shipped
     *  behaviour: the moc3 and its textures stream from `apiBaseUrl`. `local`
     *  serves the same `~/.lucky/live2d` tree over a loopback server, which is
     *  what makes a remote backend usable on a thin uplink — the manifest and
     *  vocabulary still come from the backend, the megabytes do not. */
    live2dModelSource: z.enum(['remote', 'local']).default('remote'),
    alwaysOnTop: z.boolean().default(true),
    ttsEnabled: z.boolean().default(TTS_DEFAULTS.ttsEnabled),
    autoPlayTTS: z.boolean().default(TTS_DEFAULTS.autoPlayTTS),
    // Shortest sentence the queue speaks on its own; a shorter one rides with
    // the next. 1 restores splitting at every boundary.
    ttsMinSegmentChars: z.number().int().min(1).default(TTS_DEFAULTS.ttsMinSegmentChars),
    /** How loud and how fast the pet speaks — the window's own preference,
     *  sent with every synthesis request. */
    ttsVolume: z.number().min(0).max(1).default(TTS_DEFAULTS.voiceVolume),
    ttsSpeed: z.number().min(0.5).max(2).default(TTS_DEFAULTS.voiceSpeed),
    // Voice input (offline Whisper). Nested defaults (seeded from
    // VOICE_INPUT_DEFAULTS) fill in any missing field, so a settings file
    // from before this feature existed upgrades cleanly.
    voiceInput: z
      .object({
        enabled: z.boolean().default(VOICE_INPUT_DEFAULTS.enabled),
        modelId: z.string().default(VOICE_INPUT_DEFAULTS.modelId),
        hotkey: z.string().default(VOICE_INPUT_DEFAULTS.hotkey),
        autoSend: z.boolean().default(VOICE_INPUT_DEFAULTS.autoSend),
      })
      .default(VOICE_INPUT_DEFAULTS),
    chatInputIdleMs: z.number().int().positive().default(CHAT_INPUT_DEFAULTS.idleMs),
  })
  .default({})

export const SettingsPatchSchema = z.object({
  sessionId: z.string().min(1).optional(),
  apiBaseUrl: z.string().url().optional(),
  remoteBaseUrl: z.string().url().optional(),
  live2dModelSource: z.enum(['remote', 'local']).optional(),
  alwaysOnTop: z.boolean().optional(),
  ttsEnabled: z.boolean().optional(),
  autoPlayTTS: z.boolean().optional(),
  ttsVolume: z.number().min(0).max(1).optional(),
  ttsSpeed: z.number().min(0.5).max(2).optional(),
  // Voice input is replaced wholesale on patch (the General panel sends
  // a full {enabled,modelId,hotkey} object — no partial-field edits).
  voiceInput: z
    .object({
      enabled: z.boolean(),
      modelId: z.string(),
      hotkey: z.string(),
      autoSend: z.boolean(),
    })
    .optional(),
  chatInputIdleMs: z.number().int().positive().optional(),
})

const SETTINGS_DIR = join(homedir(), '.lucky')
const SETTINGS_FILE = join(SETTINGS_DIR, 'live2d-config.json')
/** Installer-owned remote mode. A shell-only install writes this file; the
 *  normal config stays untouched. */
const REMOTE_FILE = join(SETTINGS_DIR, 'remote.json')

function ensureDir(): void {
  if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true })
}

/** Overlay the installer-owned origin on the raw settings. The remote file is
 *  authoritative when present (Windows NSIS writes it), otherwise a packaged
 *  shell reads the copy bundled beside the app (macOS/Linux shell-only). */
function applyRemoteOverride(raw: Record<string, unknown>): void {
  const files = [REMOTE_FILE]
  // A macOS/Linux shell-only artifact carries its origin beside the app;
  // there is no NSIS page on those platforms to ask for it.
  if (process.resourcesPath) files.push(join(process.resourcesPath, 'remote.json'))
  for (const file of files) {
    if (!existsSync(file)) continue
    try {
      const remote = JSON.parse(readFileSync(file, 'utf-8')) as { remoteBaseUrl?: unknown }
      if (typeof remote.remoteBaseUrl === 'string') raw.remoteBaseUrl = remote.remoteBaseUrl
      return
    } catch {
      /* unreadable file — keep looking, then keep the local configuration */
    }
  }
}

export function loadSettings(): Settings {
  ensureDir()
  let raw: Record<string, unknown> = {}
  let invalid = false
  if (existsSync(SETTINGS_FILE)) {
    try {
      raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as Record<string, unknown>
    } catch (e: unknown) {
      const msg = e instanceof Error ? errorMessage(e) : String(e)
      log.warn(`live2d-config.json 解析失败，用默认: ${msg}`)
      invalid = true
    }
  }
  // Before the parse and on BOTH paths: a fresh remote install has no
  // live2d-config.json yet, and the first launch is exactly the one that must
  // not spawn a local backend or point at localhost.
  applyRemoteOverride(raw)
  const settings = SettingsSchema.parse(raw)
  if (invalid || !existsSync(SETTINGS_FILE)) saveSettings(settings)
  return settings
}

export function saveSettings(s: Settings): void {
  ensureDir()
  writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2))
}

/**
 * The Zod-parsed default settings object. Used by the IPC `settings:defaults`
 * so the renderer can show "reset to default" affordances without
 * duplicating default values across the two processes. Re-parsed on every
 * call so future schema changes flow through automatically.
 */
export function getDefaultSettings(): Settings {
  return SettingsSchema.parse({})
}
