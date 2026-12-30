// Shared config used by both main process and renderer.
// Keep this file tiny — values that need to be in sync between the two processes.

/** Window geometry limits applied by main when resizing. */
export const WINDOW_LIMITS = {
  minW: 200,
  minH: 240,
  /** Pet never covers more than this fraction of the work area. */
  maxRatio: 0.7,
  /** Default offset from screen edges when placing the window. */
  edgeOffset: 20,
} as const

/** Default window size when launching. */
export const WINDOW_DEFAULTS = {
  defaultWidth: 280,
  defaultHeight: 360,
} as const

/** The port the web application is served on, beside the backend's own. The web
 *  head binds it too, so the document and `/api` share an origin there.
 *
 *  Read from the environment so the BUILD and the SERVER agree: apps/web's vite
 *  config pins its dev server to this value, and the backend binds it — two
 *  readers of one number, which must move together. `LUCKY_WEB_PORT` moves both;
 *  the default is the address the desktop has always used.
 *
 *  (The API's own port is the separate `config.api.port` — this is the
 *  document's, and it is deliberately not read from config.json: vite needs it
 *  at build time, when no config file is in play.) */
export const WEB_PORT = Number(process.env.LUCKY_WEB_PORT) || 5173

/** Filename patterns we treat as Live2D model descriptors. */
export const MODEL_GLOBS: readonly string[] = ['*.model3.json']

/** Subdirectories we never recurse into when scanning for models. */
export const MODEL_SKIP_DIRS: readonly string[] = ['node_modules']

/** TTS defaults. Single source of truth — main's Zod schema and the
 *  renderer's initial chat state both read from this object. Field
 *  names match the `Settings` type so the same shape flows through
 *  IPC, the chat store, and persisted config. Which voice the pet
 *  speaks with is not here: the backend resolves it from the persona
 *  card and the engine's own row. */
export const TTS_DEFAULTS = {
  ttsEnabled: true,
  autoPlayTTS: true,
  voiceVolume: 0.8,
  voiceSpeed: 1.0,
  /** Per-segment synthesis fetch/stall timeout (ms). Covers the wait for
   *  response headers (cloud synthesis starts after generating a segment) and
   *  each body read; past it the segment fails instead of wedging the queue. */
  ttsRequestTimeoutMs: 30_000,
} as const

/** Voice input (speech recognition in the Electron main process) defaults.
 *  Single source of truth — main's Zod schema and the renderer both read
 *  this. The hotkey may be a single key ("t") or a modifier combo
 *  ("ctrl+shift+v", "meta+k"). In the desktop shell a modifier combo is
 *  registered OS-wide (toggle start/stop via Electron's globalShortcut);
 *  a bare key stays window-local push-to-talk, where the renderer matches
 *  every modifier strictly (extra modifiers on the event disqualify it) so
 *  the same key bound with and without a modifier never collide. `autoSend`
 *  fires the recognized text straight through the chat pipeline when
 *  recognition ends; turn it off to leave the dictated text in the input
 *  box for editing before sending.
 *
 *  `modelId` selects a model from the registered STT provider plugins; empty
 *  means the active provider's default model. */
export const VOICE_INPUT_DEFAULTS = {
  enabled: true,
  modelId: '',
  hotkey: 't',
  autoSend: true,
} as const

/** Idle timeout (ms) for the chat input box — the input auto-closes
 *  after this many ms of no keystrokes. Renderer resets on every
 *  keydown while the input is open. */
export const CHAT_INPUT_DEFAULTS = {
  idleMs: 60_000,
} as const
