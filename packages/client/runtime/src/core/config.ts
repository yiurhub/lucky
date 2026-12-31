// TTS defaults come from @lucky/contracts so main + renderer stay in sync;
// everything user-configurable flows through `settings.get()`.

export { TTS_DEFAULTS } from '@lucky/contracts/app-config.js'

/** Chat store limits */
export const CHAT_LIMITS = {
  /** Max messages kept in the store (we show fewer visually via CSS). */
  maxMessages: 6,
  /** Cap on intermediate (Think/tool) rows shown at once. Prose bubbles are
   *  not capped: the speech queue holds later prose behind the sounding one
   *  and the overlay retires finished prose on its own clock. */
  maxVisible: 3,
  /** Cap on tool-status bubbles specifically — a chatty tool round keeps
   *  only its newest rows on the mascot stack. */
  maxToolBubbles: 3,
}

/** Default toast duration. */
export const TOAST_DURATION_MS = 3000
/** Error toast duration (longer, with retry). */
export const TOAST_DURATION_ERROR_MS = 6000

/** Scale used to fit the model inside the canvas (smaller = more padding). */
export const MODEL_FIT_SCALE = 0.9
