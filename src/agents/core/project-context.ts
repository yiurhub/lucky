/** Load project instruction files from a working directory (Hermes
 *  `prompt_builder._build_job_prompt` parity): AGENTS.md / CLAUDE.md /
 *  .cursorrules / .cursor/rules/*.mdc are read in that priority order and
 *  returned as one formatted block for prepending to a run prompt. Returns
 *  "" when cwd is missing or nothing was found. Best-effort — per-file read
 *  failures are skipped, never thrown. */
import { join, basename } from 'path';
import { readFile, readdir } from 'fs/promises';

const MAX_FILE_CHARS = 8000;
const ROOT_FILES = ['AGENTS.md', 'agents.md', 'CLAUDE.md', 'claude.md', '.cursorrules'];

export async function loadProjectContext(cwd?: string): Promise<string> {
  if (!cwd) return '';
  const files = ROOT_FILES.map((name) => join(cwd, name));
  try {
    for (const name of (await readdir(join(cwd, '.cursor', 'rules'))).filter((n) => n.endsWith('.mdc')).sort()) {
      files.push(join(cwd, '.cursor', 'rules', name));
    }
  } catch {
    /* no .cursor/rules dir — that tier simply has no candidates */
  }
  const sections: string[] = [];
  for (const file of files) {
    try {
      const content = (await readFile(file, 'utf-8')).slice(0, MAX_FILE_CHARS);
      if (content.trim()) sections.push(`### ${basename(file)}\n${content}`);
    } catch {
      /* missing/unreadable — skip */
    }
  }
  if (!sections.length) return '';
  return `## Project context\nThe following project instruction files were loaded from the working directory. Adhere to them.\n\n${sections.join('\n\n')}\n`;
}
