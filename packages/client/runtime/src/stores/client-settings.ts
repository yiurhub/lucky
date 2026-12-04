// Client preferences — the values the UI owns rather than the backend: how the
// pet speaks, the voice-input configuration, the chat input's idle delay. They
// live in the window's own storage, so every host reads the same place and a
// browser has one at all.
//
// The host fields (`apiBaseUrl`, `alwaysOnTop`) are not preferences: the
// desktop shell owns them and a browser has neither, so they are read from and
// written to the host bridge while the preference half stays local.
import { CHAT_INPUT_DEFAULTS, TTS_DEFAULTS, VOICE_INPUT_DEFAULTS } from '@lucky/contracts/app-config.js'
import type { Settings } from '@lucky/contracts/types.js'
import { shell } from '../host.js'

/** The half of `Settings` this store owns. */
export type ClientSettings = Omit<Settings, 'sessionId' | 'apiBaseUrl' | 'remoteBaseUrl' | 'alwaysOnTop'>

const KEY = 'lucky:settings'
/** A browser has no shell settings file, so its remote origin lives here. */
const REMOTE_KEY = 'lucky:remoteBaseUrl'
const subscribers = new Set<() => void>()

function localRemote(): string {
  try {
    return localStorage.getItem(REMOTE_KEY) ?? ''
  } catch {
    return ''
  }
}

/** The shipped defaults, rebuilt per call so a caller can't mutate the store. */
export function defaultClientSettings(): ClientSettings {
  return {
    ttsEnabled: TTS_DEFAULTS.ttsEnabled,
    autoPlayTTS: TTS_DEFAULTS.autoPlayTTS,
    ttsMinSegmentChars: TTS_DEFAULTS.ttsMinSegmentChars,
    ttsVolume: TTS_DEFAULTS.voiceVolume,
    ttsSpeed: TTS_DEFAULTS.voiceSpeed,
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

/** Re-read the stored value: a sibling window of this origin wrote it. */
function refresh(): void {
  cached = null
  for (const cb of subscribers) cb()
}

// Attached here, not per subscriber: the cache outlives every panel, and a
// write that lands while nothing is subscribed must still drop it.
window.addEventListener('storage', (e) => {
  if (e.key === KEY) refresh()
})

/** Notified on every change, in this window and in any other on this origin. */
export function subscribeClientSettings(cb: () => void): () => void {
  subscribers.add(cb)
  return () => {
    subscribers.delete(cb)
  }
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
    const { sessionId, apiBaseUrl, remoteBaseUrl, alwaysOnTop, ...prefs } = hostCached
    void sessionId
    void apiBaseUrl
    void remoteBaseUrl
    void alwaysOnTop
    if (Object.keys(prefs).length > 0) write({ ...defaultClientSettings(), ...prefs })
  }
  return hostCached
}

/** The backend's address. The desktop shell's own settings name it — the app
 *  can be pointed at a backend elsewhere — while a browser is served by the
 *  backend itself, so the page's origin is the answer. Read on its own rather
 *  than through `getSettings()`: every API call awaits this, and the session
 *  read below is a session-list fold, not something a request should queue on. */
export async function getApiBaseUrl(): Promise<string> {
  return localRemote() || (await hostSettings()).apiBaseUrl || location.origin
}

/** The backend's active session. That flag is the only authority both hosts
 *  share: the desktop's file keeps a copy for its own IPC paths, but a browser
 *  has no file at all, and `POST /sessions/:id/bind` is what moves it. Cached —
 *  the list route folds every session's transcript, so a read per caller is not
 *  free, and one window's first paint asks from several modules at once. */
let activeSessionId: string | null = null
let inFlight: Promise<string> | null = null
/** Bumped by {@link invalidateSessionCache}: a read that started before a bind
 *  must not put the session it saw back in the cache. */
let generation = 0

async function readActiveSession(base: string): Promise<string> {
  // No explicit bind: the desktop already records the window's session in its
  // own settings; a browser starts on the default seat. The same record is the
  // fallback while the backend is unreachable — a window opened mid-restart
  // must not pin itself to the default seat.
  const fallback = async (): Promise<string> => (await hostSettings()).sessionId || 'main'
  try {
    const res = await fetch(`${base}/api/v1/sessions/active`)
    if (!res.ok) return await fallback()
    const body = (await res.json()) as { id?: unknown }
    if (typeof body.id === 'string' && body.id !== '') return body.id
    return await fallback()
  } catch {
    return fallback()
  }
}

async function resolveSessionId(base: string): Promise<string> {
  if (activeSessionId !== null) return activeSessionId
  const gen = generation
  const pending = (inFlight ??= readActiveSession(base).finally(() => { inFlight = null }))
  const id = await pending
  // A bind landed while this read was in flight — its id is the newer truth.
  if (gen !== generation) return resolveSessionId(base)
  activeSessionId = id
  return id
}

/** The backend announced which session is active: no read needed. */
export function setActiveSession(id: string): void {
  activeSessionId = id
}

/** The session this client follows. */
export async function getSessionId(): Promise<string> {
  return resolveSessionId(await getApiBaseUrl())
}

/** Drop the cached active session so the next read re-resolves it — a bind
 *  moved it. */
export function invalidateSessionCache(): void {
  activeSessionId = null
  generation += 1
}

/** The whole view a panel renders: these preferences over the host's fields. */
export async function getSettings(): Promise<Settings> {
  const host = await hostSettings()
  const remoteBaseUrl = localRemote() || host.remoteBaseUrl
  const apiBaseUrl = remoteBaseUrl || host.apiBaseUrl || location.origin
  return {
    // Only the host's own half comes from the host. Everything else the shell
    // reports (its file's copy of the TTS presets, voice input, chat idle
    // delay) is a stale snapshot of what this store owns — a browser is handed
    // none of it, so reading it here left the two hosts on different values.
    // `hostSettings()` reads that copy once, for an existing install's
    // migration into this origin's storage, and never as the answer.
    alwaysOnTop: host.alwaysOnTop ?? false,
    ...clientSettings(),
    // Resolved last: the backend's active session outranks the host's record.
    sessionId: await resolveSessionId(apiBaseUrl),
    apiBaseUrl,
    remoteBaseUrl,
  }
}

/** Persist a patch. Preference keys stay local; `alwaysOnTop` is the window's,
 *  so it goes to the host bridge — a browser has no window to pin. */
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const { alwaysOnTop, sessionId, apiBaseUrl, remoteBaseUrl, ...prefs } = patch
  void sessionId
  if (Object.keys(prefs).length > 0) write({ ...clientSettings(), ...prefs })
  // Host-owned fields: the window pin, and the backend address the shell talks
  // to. A browser has neither — its own origin is the backend it is served by.
  if (shell !== null) {
    const host: Partial<Settings> = {}
    if (alwaysOnTop !== undefined) host.alwaysOnTop = alwaysOnTop
    if (apiBaseUrl !== undefined) host.apiBaseUrl = apiBaseUrl
    if (remoteBaseUrl !== undefined) host.remoteBaseUrl = remoteBaseUrl || undefined
    if (Object.keys(host).length > 0) await shell.settings.update(host)
  } else if (remoteBaseUrl !== undefined) {
    if (remoteBaseUrl) localStorage.setItem(REMOTE_KEY, remoteBaseUrl)
    else localStorage.removeItem(REMOTE_KEY)
    for (const cb of subscribers) cb()
  }
  return getSettings()
}
