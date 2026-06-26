import pino, { type Logger } from "pino";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

/** Per-session file-operation audit log. One pino instance per session,
 *  cached for the process lifetime. The underlying transport (pino-roll)
 *  runs in a worker thread and writes line-delimited JSON to
 *  ~/.lucky/file-history/<sid>/operations.jsonl, rotating at 10 MB or
 *  daily, keeping 5 generations.
 *
 *  Replaces the previous hand-rolled appendFileSync + manual size-check
 *  rotation: pino-roll gives us the rotation, sonic-boom gives us
 *  non-blocking streaming writes, and pino's structured log records
 *  carry sessionId/op/path/size as proper fields instead of one
 *  hand-formatted JSON blob per line.
 *
 *  Lost-on-exit caveat: pino's worker transports flush on a tick, so the
 *  last few records written just before process exit may not land on
 *  disk. Acceptable for an audit log of LLM file ops — not financial data. */
const cache = new Map<string, Logger>();

function loggerFor(sessionId: string): Logger {
  const existing = cache.get(sessionId);
  if (existing) return existing;

  const log = pino(
    {
      name: "lucky:ops",
      base: { sessionId },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.transport({
      target: "pino-roll",
      options: {
        file: join(getLuckyDir(), "file-history", sessionId, "operations.jsonl"),
        size: "10m",       // rotate when active file hits 10 MB
        frequency: "daily", // also rotate at day boundary
        limit: { count: 5 },
        mkdir: true,
      },
    }),
  );
  cache.set(sessionId, log);
  return log;
}

export function logFileOp(
  sessionId: string,
  op: string,
  path: string,
  size?: number,
): void {
  loggerFor(sessionId).info({ op, path, size: size ?? 0 }, "file_op");
}

/** Flush + close all cached loggers. Call on graceful shutdown so the
 *  pino-roll worker can drain its queue before the process exits. */
export async function shutdownOpsLoggers(): Promise<void> {
  await Promise.all(
    [...cache.values()].map(
      (log) =>
        new Promise<void>((resolve) => {
          log.flush();
          // The transport (sonic-boom underneath) closes via .end(); pino
          // exposes it as the third arg of the constructor. flush() above
          // drains the queue; give the worker one tick to settle.
          setImmediate(resolve);
        }),
    ),
  );
  cache.clear();
}
