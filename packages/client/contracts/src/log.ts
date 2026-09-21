// The log line — one shape every lucky process emits, browser and node alike.
//
// dsh ships one logger for the whole tree; lucky runs in three processes (the
// backend, the renderer, the desktop main), so the shared thing is the FORMAT,
// not the sink. Every process keeps its own destination — the backend's pino
// file, the renderer's console, the desktop's userData file — and all of them
// write this line, so a scope is greppable in whichever one you are reading.
//
// A node logger's verbatim copy of `logLine` carries the same rule; node
// sources are not bundled by the web app and the web app is not loaded by the
// backend, so one literal is the whole shared surface.

/** The levels a lucky log line carries. `debug` is opt-in per process. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** One emitted line: who logged, how loudly, what, and what it carried. */
export interface LogEntry {
  /** Wall-clock ms. */
  ts: number
  /** Subsystem that logged — one word, the same in every process
   *  (`stage`, `tts`, `gateway`, `serve`). It is the filter key, so a new
   *  scope is a deliberate addition, never a file name. */
  scope: string
  level: LogLevel
  /** The message, already stringified. */
  text: string
  /** The structured half — an error's name/message/stack, a session id, a
   *  model. Rendered after the text, so the first token of a line stays the
   *  message. */
  fields?: Record<string, unknown>
}

/** The one log line: `[<scope>] <LEVEL> <text> <fields-json>`.
 *
 *  Scope first so a grep finds one subsystem; the level in one token so a
 *  severity filter is a substring; fields last so the message keeps the front
 *  of the line. `text` is `-` when empty rather than a hole, so two columns
 *  never collapse into one. */
export function logLine(entry: LogEntry): string {
  const head = `[${entry.scope}] ${entry.level.toUpperCase()} ${entry.text || '-'}`
  const fields = entry.fields
  if (!fields || Object.keys(fields).length === 0) return head
  try {
    return `${head} ${JSON.stringify(fields)}`
  } catch {
    return head
  }
}
