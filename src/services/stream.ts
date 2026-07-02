import type { Readable } from "stream";

/** Result of draining a stream with a byte cap. */
export interface DrainResult {
  /** Retained chunks. Concatenated size is ≤ `cap`. */
  chunks: Buffer[];
  /** Total bytes observed on the stream, ignoring the cap. */
  bytesSeen: number;
}

/** Drain a Readable's `data` events into Buffer[] with a byte cap.
 *  Always consumes from the pipe (so the producer never blocks on a full
 *  pipe) but only retains the first `cap` bytes; overflow is dropped.
 *  `bytesSeen` tracks total bytes observed regardless of cap so callers
 *  can show "received N, kept M" deltas. Callback errors are caught so
 *  a throwing subscriber (e.g. a bus.emit listener that fails) does
 *  not abort the drain — the stream must keep flowing. */
export function drainWithCap(
  stream: Readable | null,
  cap: number,
  onBytes: (delta: number) => void = () => {},
  onChunk: (chunk: Buffer) => void = () => {},
): DrainResult {
  const chunks: Buffer[] = [];
  let stored = 0;
  let bytesSeen = 0;
  stream?.on("data", (b: Buffer) => {
    bytesSeen += b.length;
    try { onBytes(b.length); } catch { /* listener error — drain must continue */ }
    try { onChunk(b); } catch { /* ditto */ }
    const remaining = cap - stored;
    if (remaining > 0) {
      chunks.push(remaining >= b.length ? b : b.subarray(0, remaining));
      stored += Math.min(remaining, b.length);
    }
  });
  return { chunks, bytesSeen };
}