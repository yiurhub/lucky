/** ACP transcript store — the durable conversation record for an acp session.
 *  ACP sessions have no LangGraph checkpoint, so the panel's `/history` +
 *  `/stats` reads can't come from `loadArchivedMessages`. Instead each turn
 *  appends `SessionMessage`-shaped rows (user + assistant + tool) to
 *  `~/.lucky/sessions/<sessionId>/acp-transcript.jsonl`, and the history /
 *  stats routes read them through the same wire shape. The file's presence
 *  is the "this is an ACP session" marker. */

import { existsSync } from "node:fs";
import { mkdir, readFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { SESSIONS_DIR } from "@/services/session/config.js";
import type { SessionMessage } from "@/services/session/types.js";

export function acpTranscriptPath(sessionId: string): string {
  return join(SESSIONS_DIR, sessionId, "acp-transcript.jsonl");
}

/** True when the session dir carries an ACP transcript (i.e. the session is
 *  backed by the CLI-proxy runtime rather than the LangChain pipeline). */
export function isAcpSession(sessionId: string): boolean {
  return existsSync(acpTranscriptPath(sessionId));
}

export async function appendAcpMessage(sessionId: string, msg: SessionMessage): Promise<void> {
  try {
    await mkdir(join(SESSIONS_DIR, sessionId), { recursive: true });
    await appendFile(acpTranscriptPath(sessionId), JSON.stringify(msg) + "\n", { encoding: "utf-8" });
  } catch { /* best-effort — a failed append never breaks the live turn */ }
}

/** Load the full ACP transcript as SessionMessage[] (insertion order). */
export async function loadAcpTranscript(sessionId: string): Promise<SessionMessage[]> {
  try {
    if (!isAcpSession(sessionId)) return [];
    const text = (await readFile(acpTranscriptPath(sessionId), "utf-8")).trim();
    if (!text) return [];
    const out: SessionMessage[] = [];
    for (const line of text.split("\n")) {
      try {
        const row = JSON.parse(line) as SessionMessage;
        if (row && typeof row.id === "string") out.push(row);
      } catch { /* skip corrupt row */ }
    }
    return out;
  } catch { return []; }
}
