// The renderer's logger — the one way anything in a window records what it
// did. It writes the line `@lucky/contracts/log.js` defines, so a window's
// line and the backend's differ only in where they land.
//
// A window has no file sink and no backend to depend on, so the destination is
// the browser console — the only place a renderer can always write. A node
// process keeps its own file and writes the same line, which is what makes one
// scope greppable in whichever log you happen to be reading.
import { logLine, type LogLevel } from '@lucky/contracts/log.js'

/** The floor every scope logs at, and the only knob: set
 *  `globalThis.__luckyLogLevel = 'debug'` in a devtools console to see the
 *  diagnostic lines a shipped window drops. There is no build-time dev flag to
 *  read — one bundle serves the packaged shell and the browser. */
const FLOOR: LogLevel = 'info'
/** Ordering for the floor comparison — declaration order is severity order. */
const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

/** The console method per level — the level names are the method names. */
const CONSOLE = console as unknown as Record<LogLevel, (line: string) => void>

/** Split one call into the line's two halves. `(msg)` carries no fields;
 *  `(obj, msg)` does. The message is the shape the interface declares, so an
 *  object passed in its place has no text rather than `[object Object]`. */
function fieldsOf(obj: unknown, msg?: string): { text: string; fields?: Record<string, unknown> } {
  if (msg === undefined) return { text: typeof obj === 'string' ? obj : '' }
  if (obj === null || obj === undefined) return { text: msg }
  return { text: msg, fields: obj as Record<string, unknown> }
}

/** A logger for one subsystem. The scope is its whole identity: the same word
 *  appears in the backend's file and the desktop's, so keep it stable and
 *  one-word. */
export interface Logger {
  debug: (obj: unknown, msg?: string) => void
  info: (obj: unknown, msg?: string) => void
  warn: (obj: unknown, msg?: string) => void
  error: (obj: unknown, msg?: string) => void
}

/** The logger for one scope. */
export default function log(scope: string): Logger {
  const emit = (lvl: LogLevel, obj: unknown, msg?: string): void => {
    // Read on every call, not at construction: a console-set override has to
    // reach loggers a window built before anyone set it.
    const floor = (globalThis as { __luckyLogLevel?: LogLevel }).__luckyLogLevel ?? FLOOR
    if (RANK[lvl] < RANK[floor]) return
    const { text, fields } = fieldsOf(obj, msg)
    try {
      CONSOLE[lvl](logLine({ ts: Date.now(), scope, level: lvl, text, ...(fields ? { fields } : {}) }))
    } catch {
      /* a console shim that throws must not take the caller down */
    }
  }
  return {
    debug: (obj, msg) => { emit('debug', obj, msg) },
    info: (obj, msg) => { emit('info', obj, msg) },
    warn: (obj, msg) => { emit('warn', obj, msg) },
    error: (obj, msg) => { emit('error', obj, msg) },
  }
}
