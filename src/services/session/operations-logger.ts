import pino, { type Logger } from "pino";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";

/** Per-session file-operation audit log. One pino instance per session,
 *  cached for the process lifetime. The pino-roll transport runs in a
 *  worker thread and writes line-delimited JSON to
 *  ~/.lucky/file-history/<sid>/operations.jsonl, rotating at 10 MB or
 *  daily, keeping 5 generations. Pino-roll replaces the previous hand-rolled
 *  appendFileSync rotation; sonic-boom gives non-blocking streaming writes.
 *  Lost-on-exit caveat: worker transports flush on a tick, so the last few
 *  records before process exit may not land on disk — acceptable for an
 *  audit log of LLM file ops. */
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
        size: "10m",
        frequency: "daily",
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
          // Give the worker one tick to settle after flush drains the queue.
          setImmediate(resolve);
        }),
    ),
  );
  cache.clear();
}
