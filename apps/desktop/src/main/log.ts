import { join } from 'node:path';
import { app } from 'electron';
import pino, { type Logger, type LoggerOptions } from 'pino';

const isProd = process.env.NODE_ENV === 'production';

const options: LoggerOptions = {
  level: process.env.LOG_LEVEL ?? 'info',
  base: { pid: process.pid },
  timestamp: pino.stdTimeFunctions.isoTime,
};

if (!isProd) {
  options.transport = {
    target: 'pino-pretty',
    options: { colorize: true, translateTime: 'HH:MM:ss' },
  };
}

/** Packaged runs have no attached console, so the same lines also go to a file
 *  under userData — otherwise a failed boot leaves nothing to read. */
const logger: Logger = app.isPackaged
  ? pino(options, pino.destination(join(app.getPath('userData'), 'desktop.log')))
  : pino(options);

export default logger;
