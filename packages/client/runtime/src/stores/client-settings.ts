// Client preferences — the values the UI owns rather than the backend: TTS
// presets, the voice-input configuration, the chat input's idle delay. They
// live in the window's own storage, so every host reads the same place and a
// browser has one at all.
//
// The host fields (`apiBaseUrl`, `alwaysOnTop`) are not preferences: the
// desktop shell owns them and a browser has neither, so they are read from and
// written to the host bridge while the preference half stays local.
import { CHAT_INPUT_DEFAULTS, TTS_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import { defaultVoices } from '@lucky/contracts/voices.js'
import { defaultTtsBody, type Settings } from '@lucky/contracts/types.js'
import { shell } from '../host.js'

/** The half of `Settings` this store owns. */
export type ClientSettings = Omit<Settings, 'sessionId' | 'apiBaseUrl' | 'alwaysOnTop'>

const KEY = 'lucky:settings'
const subscribers = new Set<() => void>()

/** The shipped defaults, rebuilt per call so a caller can't mutate the store. */
export function defaultClientSettings(): ClientSettings {
  return {
    ttsEnabled: TTS_DEFAULTS.ttsEnabled,
    autoPlayTTS: TTS_DEFAULTS.autoPlayTTS,
    ttsPresets: [{ id: 'default', name: '默认音色', body: defaultTtsBody() }],
    ttsActivePresetId: 'default',
    ttsVoices: defaultVoices(),
    voiceInput: { ...VOICE_INPUT_DEFAULTS },
    chatInputIdleMs: CHAT_INPUT_DEFAULTS.idleMs,
  }
}

let cached: ClientSettings | null = null

/** The stored preferences, defaults filled in. Synchronous — a panel reads it
 *  while rendering, not through a promise. */
function clientSettings(): ClientSettings {
  if (cached !== null) return cached
  let stored: Partial<ClientSettings> = {}
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ClientSettings>
  } catch {
    /* unparseable — serve the defaults; the next write replaces it */
  }
  cached = { ...defaultClientSettings(), ...stored }
  return cached
}

function write(next: ClientSettings): void {
  cached = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable (private mode, quota) — this session keeps the value */
  }
  for (const cb of subscribers) cb()
}

/** Notified on every change, in this window and in any other on this origin. */
export function subscribeClientSettings(cb: () => void): () => void {
  if (subscribers.size === 0) window.addEventListener('storage', onStorage)
  subscribers.add(cb)
  return () => {
    subscribers.delete(cb)
    if (subscribers.size === 0) window.removeEventListener('storage', onStorage)
  }
}

function onStorage(e: StorageEvent): void {
  if (e.key !== KEY) return
  cached = null
  for (const cb of subscribers) cb()
}

let hostCached: Partial<Settings> | null = null
let hostSubscribed = false

/** The host's half, or nothing in a browser. Cached: `getApiBaseUrl` runs on
 *  every request, and the host's own broadcast is what invalidates it. */
async function hostSettings(): Promise<Partial<Settings>> {
  if (shell === null) return {}
  if (!hostSubscribed) {
    hostSubscribed = true
    shell.events.on('settings:updated', () => {
      hostCached = null
    })
  }
  if (hostCached === null) hostCached = await shell.settings.get()
  // One-time migration: the preferences that used to live in the desktop's
  // `live2d-config.json`. Read them once into this origin's storage, so an
  // existing install keeps its presets; afterwards the store is the owner.
  if (localStorage.getItem(KEY) === null) {
    const { sessionId, apiBaseUrl, alwaysOnTop, ...prefs } = hostCached
    void sessionId
    void apiBaseUrl
    void alwaysOnTop
    if (Object.keys(prefs).length > 0) write({ ...defaultClientSettings(), ...prefs })
  }
  return hostCached
}

/** The whole view a panel renders: these preferences over the host's fields. */
export async function getSettings(): Promise<Settings> {
  const host = await hostSettings()
  return {
    sessionId: '',
    alwaysOnTop: false,
    ...clientSettings(),
    ...host,
    // The backend's address: the host's when one names it, and this page's own
    // origin otherwise — the backend serves this document, so either way the
    // answer is the machine the page came from. Never empty: the health probe
    // reads an empty base as "no backend" and never polls.
    apiBaseUrl: host.apiBaseUrl || location.origin,
  }
}

/** Persist a patch. Preference keys stay local; `alwaysOnTop` is the window's,
 *  so it goes to the host bridge — a browser has no window to pin. */
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const { alwaysOnTop, sessionId, apiBaseUrl, ...prefs } = patch
  void sessionId
  void apiBaseUrl
  if (Object.keys(prefs).length > 0) write({ ...clientSettings(), ...prefs })
  if (alwaysOnTop !== undefined && shell !== null) await shell.settings.update({ alwaysOnTop })
  return getSettings()
}
