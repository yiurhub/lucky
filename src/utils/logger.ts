import { join, dirname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import pino, { type Logger } from 'pino';
import { getLuckyDir } from '@/config/index.js';

const prettyPrint = process.env.NODE_ENV !== 'production';

/** Hermes parity: ALL process logs go to ~/.lucky/logs/process.log, never to
 *  stdout — stdout is reserved for user-facing output (Ink render, wizard,
 *  CLI results). Otherwise logs interleave with Ink's TTY output and corrupt
 *  the screen. Set LUCKY_LOG_STDOUT=1 to force stdout (debugging only).
 *
 *  Rotation: on each process start, if process.log exceeds 5 MB it rotates to
 *  process.1.log (keep 3 generations). Bounded growth, no pino-roll worker. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_GENERATIONS = 3;
let _fileDest: pino.DestinationStream | undefined;
function logFileDest(): pino.DestinationStream | undefined {
  if (_fileDest) return _fileDest;
  try {
    const dir = join(getLuckyDir(), 'logs');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const path = join(dir, 'process.log');
    // Rotate if oversized: shift .2→.3, .1→.2, current→.1, then truncate.
    try {
      const { statSync, renameSync, truncateSync } = require('fs');
      if (existsSync(path)) {
        const st = statSync(path);
        if (st.size > MAX_LOG_BYTES) {
          for (let i = MAX_LOG_GENERATIONS; i >= 1; i--) {
            const from = i === 1 ? path : `${path}.${i - 1}`;
            const to = `${path}.${i}`;
            if (existsSync(from)) {
              try {
                renameSync(from, to);
              } catch {}
            }
          }
          truncateSync(path);
        }
      }
    } catch {
      /* rotation best-effort */
    }
    _fileDest = pino.destination(path);
    return _fileDest;
  } catch {
    return undefined;
  }
}

export default function logger(name: string) {
  // Default level: warn — Hermes/CC parity. info/debug are chatty and fill
  // disk on long-running serve/tui; only warn+error are persisted by default.
  // LUCKY_LOG_LEVEL=info or =debug opts back in for diagnostics.
  const level = process.env.LUCKY_LOG_LEVEL ?? 'warn';
  // Explicit worker file (cluster mode) — Hermes _worker_ pattern.
  const workerFile = process.env.LUCKY_WORKER_LOG_FILE;
  if (workerFile) {
    try {
      return pino({ name: `lucky:${name}`, level }, pino.destination(workerFile)) as unknown as ReturnType<typeof pino>;
    } catch {
      /* keep functional */
    }
  }
  // Debug override: force stdout.
  if (process.env.LUCKY_LOG_STDOUT === '1') {
    return pino({
      name: `lucky:${name}`,
      level,
      transport: prettyPrint
        ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
        : undefined,
    });
  }
  // Default: file destination (Hermes parity).
  const dest = logFileDest();
  if (dest) {
    return pino({ name: `lucky:${name}`, level }, dest) as unknown as ReturnType<typeof pino>;
  }
  // Last resort: stdout.
  return pino({ name: `lucky:${name}`, level });
}

/** The logger function's return type — exported so callers (e.g. the plugin
 *  contract) can name it without value-importing this module. */
export type LuckyLogger = ReturnType<typeof logger>;

// The process accumulates listeners from our own code (cron, mcp, server
// signals, Ink stdin/resize) and from dependencies (pino-roll's worker
// thread, mcp-adapters cleanup, readline) — ~21 on a clean `lucky serve`.
// Default MaxListeners=10 fires on the first one; bump to 50. If a future
// bump crosses 50, trace with `node --trace-warnings .../lucky serve`.
process.setMaxListeners(50);

const fileLoggerCache = new Map<string, Logger>();

/** Pino instance that writes to `path` with daily + 10 MB rotation,
 *  5 generations kept. Same policy as the per-session audit log; the
 *  only knobs the caller has are the pino `name` (becomes `lucky:<name>`
 *  in every record) and the destination path.
 *
 *  Never throws out of the cache miss path: downstream callers (e.g.
 *  process event bridges) are the LAST line of defence and must not
 *  crash trying to log a previous crash. */
export function fileLogger(name: string, path: string): Logger {
  const cached = fileLoggerCache.get(path);
  if (cached) return cached;
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  } catch {
    /* pino-roll retries on its own */
  }
  const log = pino(
    {
      name: `lucky:${name}`,
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.transport({
      target: 'pino-roll',
      options: { file: path, size: '10m', frequency: 'daily', limit: { count: 5 }, mkdir: true },
    })
  );
  fileLoggerCache.set(path, log);
  return log;
}

// ----------------------------------------------------------------
// Process-level observability bridge.
//
// One entry point — `installProcessLog` — wires arbitrary `process`
// events into a category-named rotating log file. The events you want
// to capture drive the API: pass `events: ["uncaughtException",
// "unhandledRejection"]` for the catch-all fatal-error sink; pass
// `events: ["SIGINT", "SIGTERM", "beforeExit"]` for shutdown-trail;
// pass any subset for any subsystem. Each category gets its own file,
// its own pino instance, and its own fatal-exit latch so the
// `process.exit(1)` after a captured error can't recurse.
//
// What "capture" means is fixed: structured `{event, name, message,
// stack}` with level=error. What to capture and where it lands is
// per-call. No central `process_error` hardcoding, no separate files
// per subsystem boilerplate — a second `installProcessLog({category,
// events})` call from another subsystem just lands in its own file.
//
// pino-roll is a worker thread, so the LAST line on the way out may
// miss the rotation tick (typically <1s) — acceptable for a crash log.
// ----------------------------------------------------------------

export interface ProcessLogOpts {
  /** Category — drives both the pino instance name and the default file
   *  path. Each subsystem should pick a distinct value
   *  (`'process'` for the global fatal-error sink, `'mcp'` for MCP
   *  transport faults, `'shutdown'` for signal/shutdown trail, etc.)
   *  so its failures land in its own rotated file. */
  category?: string;
  /** Destination file. Defaults to `~/.lucky/logs/<category>.log`. */
  path?: string;
  /** Process events to capture. Defaults to `["uncaughtException",
   *  "unhandledRejection"]` (the fatal-error sink). Pass any subset
   *  of `process` event names — `"SIGINT"`, `"SIGTERM"`, `"SIGHUP"`,
   *  `"beforeExit"`, `"warning"`, etc. */
  events?: string[];
  /** Whether to exit 1 after capturing a fatal event (uncaughtException,
   *  unhandledRejection, exit). Default true. Set false for passive
   *  recorders (signal-trail, etc.) that shouldn't bring the process
   *  down. */
  fatal?: boolean;
  /** Override the 200ms pre-exit drain window for fatal handlers. */
  drainMs?: number;
}

const installedBridges = new Map<string, Set<string>>();
const fatalLatches = new Map<string, boolean>();

/** Install a process-event bridge into a category-named rotating log
 *  file. Idempotent: a second call with the same `category` is a
 *  no-op unless it lists additional `events` — those are merged
 *  into the existing bridge so you don't lose prior subscriptions. */
export function installProcessLog(opts: ProcessLogOpts = {}): void {
  const category = opts.category ?? 'process';
  const fatal = opts.fatal ?? true;
  const drainMs = opts.drainMs ?? 200;
  const events = opts.events ?? ['uncaughtException', 'unhandledRejection'];
  const path = opts.path ?? join(getLuckyDir(), 'logs', `${category}.log`);
  const log = fileLogger(category, path);

  const have = installedBridges.get(category) ?? new Set<string>();
  const fresh = events.filter((e) => !have.has(e));
  if (fresh.length === 0) return;
  fresh.forEach((e) => have.add(e));
  installedBridges.set(category, have);

  const exit = (): void => {
    if (!fatal) return;
    if (fatalLatches.get(category)) {
      process.exit(1);
      return;
    }
    fatalLatches.set(category, true);
    setTimeout(() => process.exit(1), drainMs).unref();
  };

  for (const event of fresh) {
    process.on(event, (payload: unknown) => {
      const err = payload instanceof Error ? payload : new Error(String(payload));
      try {
        log.error({ event, name: err.name, message: err.message, stack: err.stack }, 'process_log');
      } catch {
        /* logger broken — don't recurse */
      }
      console.error(`\n[lucky] ${category}/${event}: ${err.message}`);
      exit();
    });
  }
}

const processListeners = new Set<[string, string]>();
/** Subscribe a (category, event) pair to a handler on `process` exactly
 *  once. Without this, modules that register exit/SIGINT handlers at
 *  top level (cron, mcp-client) accumulate duplicate listeners on
 *  every reload / HMR cycle / `serve` re-entry, tripping Node's
 *  MaxListeners=10 warning. Mirrors the dedupe inside
 *  installProcessLog so any process-level hook in the codebase has one
 *  place to go. Returns true if the listener was actually registered. */
export function onceProcessOn(
  category: string,
  event: NodeJS.Signals | 'beforeExit' | 'uncaughtException' | 'unhandledRejection' | 'warning',
  handler: (...args: any[]) => void
): boolean {
  const key: [string, string] = [category, event as string];
  if (processListeners.has(key)) return false;
  processListeners.add(key);
  process.on(event as any, handler);
  return true;
}
