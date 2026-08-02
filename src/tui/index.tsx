import { render } from "ink";
import React from "react";
import type { ThreadMessageLike } from "./stubs/aui-react-ink.js";
import { App } from "./screens/REPL.js";
import { ClockProvider } from "@/tui/components/ClockContext.js";
import { registerInkInstance } from "./utils/redraw.js";

/** Async archive loader — CC parity: messages are loaded from disk BEFORE
 *  the REPL mounts and passed as `initialMessages` props. Uses
 *  better-sqlite3 (sync read) inside an async wrapper so module imports
 *  resolve reliably via the tsx loader. Returns undefined when the archive
 *  is empty so useLocalRuntime starts with a clean thread.
 *
 *  Performance: reads only the last ~200 rows from SQLite (DESC), finds
 *  the last compaction_summary boundary, returns everything after it. */
async function loadInitialMessages(sessionId: string): Promise<ThreadMessageLike[] | undefined> {
  try {
    const { join } = await import("path");
    const { existsSync } = await import("fs");
    const { getLuckyDir } = await import("@/config/index.js");
    const dbPath = join(getLuckyDir(), "sessions", sessionId, "checkpoints.db");
    if (!existsSync(dbPath)) return undefined;

    const mod = await import("better-sqlite3");
    const Database = (mod as unknown as { default?: unknown }).default ?? mod;
    const db = new (Database as new (p: string, opts?: { readonly?: boolean }) => any)(dbPath, { readonly: true });
    try {
      const { decodeCheckpoint } = await import("@/agents/checkpoint/index.js");

      const LIMIT = 200;
      const tail = db.prepare(
        `SELECT rowid, message FROM messages WHERE thread_id = ? ORDER BY rowid DESC LIMIT ?`,
      ).all(sessionId, LIMIT) as Array<{ rowid: number; message: Buffer | string }>;
      if (tail.length === 0) return undefined;

      const decoded: any[] = [];
      for (const r of tail) { try { decoded.push(decodeCheckpoint(r.message)); } catch {} }
      if (decoded.length === 0) return undefined;

      // Find the last compaction_summary in the tail window (DESC order,
      // so first match = most recent compaction).
      let boundaryIdx = -1;
      for (let j = 0; j < decoded.length; j++) {
        const m = decoded[j];
        const ak = m?.additional_kwargs ?? m?.kwargs?.additional_kwargs ?? {};
        if (ak.kind === "compaction_summary" || m?.id === "__compaction_summary__") {
          boundaryIdx = j;
          break;
        }
      }

      // Everything from the boundary forward (chronological).
      let raws: any[];
      if (boundaryIdx >= 0) {
        raws = decoded.slice(0, boundaryIdx + 1).reverse();
      } else {
        raws = decoded.reverse();
      }
      if (raws.length === 0) return undefined;

      // Convert raw LangChain messages → ThreadMessageLike.
      const { langChainToThreadLike } = await import("./adapters/langchain-bridge.js");
      const out = langChainToThreadLike(raws);
      return out.length > 0 ? out : undefined;
    } finally { db.close(); }
  } catch { return undefined; }
}

export async function startTUI(initialSession?: string): Promise<void> {
  const sessionId = initialSession || "main";
  // CC parity: load messages before mounting the REPL.
  const initialMessages = await loadInitialMessages(sessionId);
  const ink = render(<ClockProvider><App initialSession={initialSession} initialMessages={initialMessages} /></ClockProvider>, { exitOnCtrlC: false, incrementalRendering: true });
  registerInkInstance(ink);
  // Hide the terminal's native cursor. MultilineInput renders its own cursor
  // character but does not report a cursorPosition to Ink, so Ink never emits
  // the DECTCEM hide sequence - without this two cursors blink (the terminal
  // cursor at the bottom + the input's cursor char). Restored on exit so the
  // shell prompt gets its cursor back.
  process.stdout.write("\x1b[?25l");
  const restore = () => { try { process.stdout.write("\x1b[?25h"); } catch {} };
  process.once("exit", restore);
  process.once("SIGINT", restore);
  process.once("SIGTERM", restore);
}

export { App } from "./screens/REPL.js";
