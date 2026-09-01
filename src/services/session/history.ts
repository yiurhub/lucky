/** Append-only history.jsonl — TUI-owned lifecycle. Per-session input log
 *  that survives across sessions for the "history across all sessions" view. */
import { join } from 'path';
import { existsSync } from 'fs';
import { readFile, writeFile, mkdir } from 'fs/promises';
import { SESSIONS_DIR } from './config.js';

async function ensureDir() {
  if (!existsSync(SESSIONS_DIR)) await mkdir(SESSIONS_DIR, { recursive: true });
}

const HISTORY_FILE = join(SESSIONS_DIR, 'history.jsonl');

export async function appendHistory(sessionId: string, input: string): Promise<void> {
  try {
    await ensureDir();
    await writeFile(HISTORY_FILE, `${JSON.stringify({ sessionId, input, timestamp: Date.now() })  }\n`, { flag: 'a' });
  } catch {}
}

export async function loadHistory(sessionId: string, limit = 50): Promise<string[]> {
  try {
    if (!existsSync(HISTORY_FILE)) return [];
    const text = (await readFile(HISTORY_FILE, 'utf-8')).trim();
    if (!text) return [];
    const lines = text.split('\n').filter(Boolean);
    // Keep newest entries last to match TUI's "↑ walks backward" expectation.
    const filtered: string[] = [];
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (row?.sessionId === sessionId && typeof row.input === 'string') filtered.push(row.input);
      } catch {
        /* skip malformed lines */
      }
    }
    return filtered.slice(-limit);
  } catch {
    return [];
  }
}
