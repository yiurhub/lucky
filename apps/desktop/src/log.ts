import { join } from 'node:path'
import { app } from 'electron'
import pino, { type Logger, type LoggerOptions } from 'pino'
import { logOptions, scoped } from '@lucky/util-core/logger.js'

const isProd = process.env.NODE_ENV === 'production'

/** The shared node record (`@lucky/util-core/logger.js`) with this process's own
 *  level and destination — a separate process may keep its own log, the format
 *  is what it shares with the backend. */
const options: LoggerOptions = logOptions(process.env.LOG_LEVEL ?? 'info')

if (!isProd) {
  options.transport = {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'HH:MM:ss', messageKey: 'text', timestampKey: 'ts' },
  }
}

/** Packaged runs have no attached console, so the same lines also go to a file
 *  under userData — otherwise a failed boot leaves nothing to read. */
const root: Logger = app.isPackaged
  ? pino(options, pino.destination(join(app.getPath('userData'), 'desktop.log')))
  : pino(options)

/** One record, one scope — pino CONCATENATES a child's bindings over its
 *  parent's, so binding a second one on the same instance writes the key
 *  twice. Every module therefore derives its logger from this scope-less root
 *  through this helper, never from another scoped logger. */
export const scope = (name: string): Logger => scoped(root, name)
export default scope('desktop')
