/** Plugin-local logger with an in-memory ring — gateway platform logs feed
 *  the visualization page's log viewer (no file sink; the ring is the log).
 *  Pino-style call shapes: log.info(msg) / log.info({...}, msg). */

export interface GatewayLogEntry {
  ts: number;
  scope: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  text: string;
}

const RING_CAP = 400;
const ring: GatewayLogEntry[] = [];

function push(scope: string, level: GatewayLogEntry['level'], obj: unknown, msg?: unknown): void {
  const text =
    msg === undefined ? String(obj ?? '') : `${String(msg)} ${obj === undefined ? '' : JSON.stringify(obj)}`.trim();
  ring.push({ ts: Date.now(), scope, level, text });
  if (ring.length > RING_CAP) ring.splice(0, ring.length - RING_CAP);
  const line = `[${scope}] ${text}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (level === 'debug') console.debug(line);
  else console.log(line);
}

export function gatewayLogs(): GatewayLogEntry[] {
  return ring.slice();
}

type LogFn = (obj: unknown, msg?: string) => void;

export interface RingLogger {
  info: LogFn;
  warn: LogFn;
  error: LogFn;
  debug: LogFn;
}

export default function logger(scope: string): RingLogger {
  return {
    info: (obj, msg) => push(scope, 'info', obj, msg),
    warn: (obj, msg) => push(scope, 'warn', obj, msg),
    error: (obj, msg) => push(scope, 'error', obj, msg),
    debug: (obj, msg) => push(scope, 'debug', obj, msg),
  };
}
