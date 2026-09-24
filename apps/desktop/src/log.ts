import { join } from 'node:path'
import { app } from 'electron'
import pino, { type Logger, type LoggerOptions } from 'pino'
import { logOptions, scoped } from '@lucky/util-core/logger.js'

/** The shared node record (`@lucky/util-core/logger.js`) with this process's own
 *  level and destination — a separate process may keep its own log, the format
 *  is what it shares with the backend. */
const options: LoggerOptions = logOptions(process.env.LOG_LEVEL ?? 'info')

/** This process's sink: its own file under userData, in every run. The shared
 *  thing across processes is the FORMAT, not the sink (`@lucky/contracts/log.ts`)
 *  — the desktop's is this file, the backend's is `~/.lucky/logs/process.log`,
 *  and the shell pipes each renderer console message into this one (main.ts), so
 *  a window that misbehaves leaves a line here. No pretty transport: a second
 *  rendering would be a second format, and pino rejects a custom level
 *  formatter (the shared record's `level` label) beside one anyway. */
const LOG_FILE = join(app.getPath('userData'), 'desktop.log')

const root: Logger = pino(options, pino.destination(LOG_FILE))

/** One record, one scope — pino CONCATENATES a child's bindings over its
 *  parent's, so binding a second one on the same instance writes the key
 *  twice. Every module therefore derives its logger from this scope-less root
 *  through this helper, never from another scoped logger. */
export const scope = (name: string): Logger => scoped(root, name)
export default scope('desktop')
