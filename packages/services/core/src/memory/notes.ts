/** Durable notes for the memory tool: one markdown file per scope under
 *  ~/.lucky/memory — USER.md holds the cross-session profile, <sid>/MEMORY.md
 *  one session's own notes. The file IS the store (hand-editable, and what the
 *  console's memory panel reads); entries are single-line bullets, so
 *  add/replace/remove split and rejoin on the line boundary. */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getLuckyDir } from '@lucky/config-core';

/** Notes scope: the agent's own per-session notes, or the shared user profile. */
export type Target = 'memory' | 'user';

/** Character budget per scope — the memory tool's hard cap. */
export const ENTRY_LIMITS: Record<Target, number> = { memory: 2200, user: 1375 };

const NOTES_DIR = join(getLuckyDir(), 'memory');

/** The file one scope's entries live in. */
export function notesFile(target: Target, sid: string): string {
  return target === 'user' ? join(NOTES_DIR, 'USER.md') : join(NOTES_DIR, sid, 'MEMORY.md');
}

/** Entries as the tool sees them: one bullet per line. Blank lines, headings
 *  and duplicates collapse away, so a hand-edit cannot double an entry. */
export function parseEntries(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) continue;
    const entry = line.replace(/^\s*[-*]\s+/, '').trim();
    if (entry && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out;
}

/** The rendered form of one entry list — bullets, no trailing newline. An
 *  entry is one bullet, so a newline inside one collapses to a space. */
export function renderEntries(entries: string[]): string {
  return entries.map((e) => `- ${e.replace(/\s*\n\s*/g, ' ')}`).join('\n');
}

/** The on-disk form of one entry list — the inverse of `parseEntries`. */
export function serializeEntries(entries: string[]): string {
  const text = renderEntries(entries);
  return text ? `${text}\n` : '';
}

/** One scope's entries; a missing file reads as empty. */
export async function readEntries(target: Target, sid: string): Promise<string[]> {
  try {
    return parseEntries(await readFile(notesFile(target, sid), 'utf-8'));
  } catch {
    return [];
  }
}

/** Replace one scope's entries on disk. */
export async function writeEntries(target: Target, sid: string, entries: string[]): Promise<void> {
  const file = notesFile(target, sid);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, serializeEntries(entries));
}

/** Every scope's entries as they sit on disk — the prompt mirror's seed and
 *  its periodic refresh, so a hand-edit reaches the next turn. */
export async function readAllEntries(): Promise<Array<{ target: Target; sid: string; entries: string[] }>> {
  const all: Array<{ target: Target; sid: string; entries: string[] }> = [
    { target: 'user', sid: '', entries: await readEntries('user', '') },
  ];
  const dirs = await readdir(NOTES_DIR, { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (d.isDirectory()) all.push({ target: 'memory', sid: d.name, entries: await readEntries('memory', d.name) });
  }
  return all;
}

/** Content characters of one entry list — what the budget is measured on. */
export function entriesChars(entries: string[]): number {
  return entries.join('\n').length;
}
