/** Bounded Markdown memory notes — curated long-term memory.
 *
 *  Co-located with mem0 in `memory.dataDir` (default
 *  `~/.lucky/workspaces/memory/`); override via `memory.notesDir`
 *  when you want to keep them separate. Two files, hard char caps,
 *  write-time enforcement — over-cap writes return an error, never
 *  silently truncate. Snapshots are frozen at session bind so the
 *  system-prompt prefix stays byte-stable for the whole session
 *  (cache-friendly). */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { LRUCache } from "lru-cache";
import { loadConfig } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("memory-notes");

const SNAPSHOT_PREFIX = "memnotes:snapshot:";
const snapshots = new LRUCache<string, string>({ max: 256 });

// File-name convention — fixed, not configurable.
// The names show up in the system-prompt banner ("MEMORY (your
// personal notes)") and any external tooling that reads the notes
// directly. Renaming would break those contracts.
const FILE_NAMES = { memory: "MEMORY.md", user: "USER.md" } as const;
// Section headers shown in the system prompt — fixed strings for
// the same reason. Translators / rebranders fork the module.
const HEADERS = { memory: "MEMORY (your personal notes)", user: "USER (user profile)" } as const;
// Entry separator on disk + in the prompt — fixed; substring-match
// replace/remove relies on a deterministic byte between entries.
const SEP = "§ ";

const notesDir = () => loadConfig().memory.notesDir ?? loadConfig().memory.dataDir;
const fileFor = (t: "memory" | "user") => join(notesDir(), FILE_NAMES[t]);

const readFile = (t: "memory" | "user"): { content: string; charLimit: number } => {
  const cfg = loadConfig().memory;
  const charLimit = t === "memory" ? cfg.memoryCharLimit : cfg.userCharLimit;
  const p = fileFor(t);
  return { content: existsSync(p) ? readFileSync(p, "utf-8") : "", charLimit };
};

const persist = (t: "memory" | "user", content: string) => {
  mkdirSync(notesDir(), { recursive: true });
  writeFileSync(fileFor(t), content);
};

export type AddResult =
  | { ok: true; charCount: number; charLimit: number }
  | { ok: false; reason: "limit"; target: "memory" | "user"; current: number; charLimit: number; attempted: number };

export function addEntry(target: "memory" | "user", entry: string): AddResult {
  const trimmed = entry.trim();
  if (!trimmed) return { ok: false, reason: "limit", target, current: 0, charLimit: 0, attempted: 0 };
  const f = readFile(target);
  const next = f.content ? f.content + SEP + trimmed : trimmed;
  if (next.length > f.charLimit) {
    return { ok: false, reason: "limit", target, current: f.content.length, charLimit: f.charLimit, attempted: next.length };
  }
  persist(target, next);
  log.info({ target, delta: trimmed.length, total: next.length, cap: f.charLimit }, "memory entry appended");
  return { ok: true, charCount: next.length, charLimit: f.charLimit };
}

export type ReplaceResult =
  | { ok: true; charCount: number; charLimit: number }
  | { ok: false; reason: "not_found" | "limit" | "ambiguous"; target: "memory" | "user"; current: number; charLimit: number };

export function replaceEntry(target: "memory" | "user", oldText: string, newText: string): ReplaceResult {
  const f = readFile(target);
  const occ = f.content.split(oldText).length - 1;
  if (occ === 0) return { ok: false, reason: "not_found", target, current: f.content.length, charLimit: f.charLimit };
  if (occ > 1) return { ok: false, reason: "ambiguous", target, current: f.content.length, charLimit: f.charLimit };
  const next = f.content.replace(oldText, newText.trim());
  if (next.length > f.charLimit) {
    return { ok: false, reason: "limit", target, current: f.content.length, charLimit: f.charLimit };
  }
  persist(target, next);
  return { ok: true, charCount: next.length, charLimit: f.charLimit };
}

export type RemoveResult =
  | { ok: true; charCount: number; charLimit: number }
  | { ok: false; reason: "not_found" | "ambiguous"; target: "memory" | "user"; current: number; charLimit: number };

export function removeEntry(target: "memory" | "user", oldText: string): RemoveResult {
  const f = readFile(target);
  const occ = f.content.split(oldText).length - 1;
  if (occ === 0) return { ok: false, reason: "not_found", target, current: f.content.length, charLimit: f.charLimit };
  if (occ > 1) return { ok: false, reason: "ambiguous", target, current: f.content.length, charLimit: f.charLimit };
  const idx = f.content.indexOf(oldText);
  const sepRe = new RegExp(`§\\s*$`);
  const leadingSepRe = new RegExp(`^\\s*§`);
  const before = f.content.slice(0, idx).replace(sepRe, "");
  const after = f.content.slice(idx + oldText.length).replace(leadingSepRe, "");
  const next = (before + after).trim();
  persist(target, next);
  return { ok: true, charCount: next.length, charLimit: f.charLimit };
}

/** Read the FROZEN snapshot for a session. Cached by sessionId so
 *  multiple live sessions see independent copies. Drops the snapshot
 *  on session bind so the next system-prompt build reads fresh. */
export function readSnapshot(sessionId: string, target: "memory" | "user"): string | null {
  const key = `${SNAPSHOT_PREFIX}${target}:${sessionId}`;
  const cached = snapshots.get(key);
  if (cached !== undefined) return cached;
  const content = readFile(target).content;
  snapshots.set(key, content);
  return content;
}

export function dropSnapshot(sessionId: string): void {
  snapshots.delete(`${SNAPSHOT_PREFIX}memory:${sessionId}`);
  snapshots.delete(`${SNAPSHOT_PREFIX}user:${sessionId}`);
}

export function ensureNotesDir(): void {
  mkdirSync(notesDir(), { recursive: true });
}

/** Render the notes block for the system prompt. Returns null when
 *  both files are empty so the caller can skip the section header.
 *  Wrapped in `<notes>...</notes>` to match the `<memory_context>` /
 *  `<caller>` tag convention used by every other block in the system
 *  prompt — explicit opening/closing makes block boundaries parseable
 *  for the LLM and keeps the wrapping pattern uniform across blocks. */
export function buildPromptBlock(sessionId: string): string | null {
  const mem = readSnapshot(sessionId, "memory");
  const usr = readSnapshot(sessionId, "user");
  if (!mem && !usr) return null;
  const { memoryCharLimit, userCharLimit } = loadConfig().memory;
  const lines: string[] = [];
  if (mem) lines.push(`# MEMORY (your personal notes) [${pct(mem.length, memoryCharLimit)} — ${mem.length}/${memoryCharLimit} chars]\n${mem}`);
  if (usr) lines.push(`# USER (user profile) [${pct(usr.length, userCharLimit)} — ${usr.length}/${userCharLimit} chars]\n${usr}`);
  return `<notes>\n${lines.join("\n\n")}\n</notes>`;
}

const pct = (n: number, cap: number) => `${Math.round((n / cap) * 100)}%`;