import { errorMessage } from '@lucky/util-core/errors.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { z } from 'zod'
import { defaultTtsBody, type Settings } from '@lucky/contracts/types.js'
import { CHAT_INPUT_DEFAULTS, TTS_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import { defaultVoices } from '@lucky/contracts/voices.js'
import { getApiPort } from '@lucky/settings/store.js'
import { scope } from './log.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('settings')

/** Body template: dynamic values are `:placeholder` strings the
 *  backend substitutes at request time; static defaults (audio /
 *  pronunciation / subtitle / stream) are concrete values. Provider
 *  selection is backend config, NOT a preset field. */
const TtsPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  body: z.record(z.unknown()),
})

/** User-added TTS voices, keyed by engine id. Editor uses this for the picker;
 *  new entries from the "+ 添加音色" button write here. */
const VoiceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
})
const CustomVoicesSchema = z.record(z.string(), z.array(VoiceSchema))

export const SettingsSchema = z
  .object({
    sessionId: z.string().min(1).default('main'),
    // The origin for a machine that has never chosen one: the port comes from
    // the settings store — the same read the backend itself obeys, so a changed
    // `config.api.port` cannot leave the shell probing a port nobody binds,
    // starting a second backend and then reaching neither.
    apiBaseUrl: z.string().url().default(() => `http://127.0.0.1:${getApiPort()}`),
    alwaysOnTop: z.boolean().default(true),
    ttsEnabled: z.boolean().default(TTS_DEFAULTS.ttsEnabled),
    autoPlayTTS: z.boolean().default(TTS_DEFAULTS.autoPlayTTS),
    // Shortest sentence the queue speaks on its own; a shorter one rides with
    // the next. 1 restores splitting at every boundary.
    ttsMinSegmentChars: z.number().int().min(1).default(TTS_DEFAULTS.ttsMinSegmentChars),
    // TTS preferences live on the renderer side now. The schema
    // accepts a list + active id; on first run (no saved file) the
    // list is empty and the migration in `loadSettings()` seeds
    // one default preset from the legacy single-field values so
    // existing users don't lose their voice/speed/volume choice.
    ttsPresets: z.array(TtsPresetSchema).default([]),
    ttsActivePresetId: z.string().default(''),
    // Omitted when the user hasn't added any custom voice yet.
    ttsVoices: CustomVoicesSchema.optional(),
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
  alwaysOnTop: z.boolean().optional(),
  ttsEnabled: z.boolean().optional(),
  autoPlayTTS: z.boolean().optional(),
  ttsPresets: z.array(TtsPresetSchema).optional(),
  ttsActivePresetId: z.string().optional(),
  ttsVoices: CustomVoicesSchema.optional(),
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

function ensureDir(): void {
  if (!existsSync(SETTINGS_DIR)) mkdirSync(SETTINGS_DIR, { recursive: true })
}

export function loadSettings(): Settings {
  ensureDir()
  if (!existsSync(SETTINGS_FILE)) {
    const def = SettingsSchema.parse({})
    // First-run seed: default preset + voice registry. Voices
    // ship as `defaultVoices()` from @lucky/contracts/voices (built-in
    // table there), then live in `ttsVoices` for the runtime so
    // user edits persist. Preset stays in sync with the same
    // factory the renderer uses.
    def.ttsVoices = defaultVoices()
    if (def.ttsPresets.length === 0) {
      def.ttsPresets = [{ id: 'default', name: '默认音色', body: defaultTtsBody() }]
      def.ttsActivePresetId = 'default'
    }
    saveSettings(def)
    return def
  }
  try {
    const raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8')) as { ttsPresets?: unknown; ttsVoice?: unknown }
    // Migration: existing live2d-config.json files (pre-preset) carry
    // voiceVolume / voiceSpeed / ttsVoice as flat fields. On first
    // load after this update, lift those into a single default
    // preset + active id, then drop the legacy fields.
    if (!Array.isArray(raw.ttsPresets) && typeof raw.ttsVoice === 'string') {
      const legacy = raw as { ttsVoice: string; voiceSpeed?: number; voiceVolume?: number }
      const def = SettingsSchema.parse(raw)
      const body = defaultTtsBody()
      // Stamp the user's saved voice / speed / volume into the new
      // body so existing users don't lose their selection.
      const vs = (body.voice_setting ?? {}) as Record<string, unknown>
      vs.voice_id = legacy.ttsVoice
      if (typeof legacy.voiceSpeed === 'number') vs.speed = legacy.voiceSpeed
      if (typeof legacy.voiceVolume === 'number') vs.vol = legacy.voiceVolume
      body.voice_setting = vs
      def.ttsPresets = [{ id: 'default', name: '默认音色', body }]
      def.ttsActivePresetId = 'default'
      delete (def as unknown as Record<string, unknown>).ttsVoice
      delete (def as unknown as Record<string, unknown>).voiceSpeed
      delete (def as unknown as Record<string, unknown>).voiceVolume
      saveSettings(def)
      return def
    }
    const def = SettingsSchema.parse(raw)
    // Migration: older settings files don't carry `ttsVoices`
    // (the voice registry used to be a hardcoded constant in the
    // renderer). Seed the defaults on first load so the picker
    // isn't empty for existing users.
    if (!def.ttsVoices || Object.keys(def.ttsVoices).length === 0) {
      def.ttsVoices = defaultVoices()
      saveSettings(def)
    }
    return def
  } catch (e: unknown) {
    const msg = e instanceof Error ? errorMessage(e) : String(e)
    log.warn(`live2d-config.json 解析失败，用默认: ${msg}`)
    const def = SettingsSchema.parse({})
    // Same first-run seed as the no-file path: voice registry +
    // default preset so the renderer has something to render.
    def.ttsVoices = defaultVoices()
    if (def.ttsPresets.length === 0) {
      def.ttsPresets = [{ id: 'default', name: '默认音色', body: defaultTtsBody() }]
      def.ttsActivePresetId = 'default'
    }
    saveSettings(def)
    return def
  }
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
