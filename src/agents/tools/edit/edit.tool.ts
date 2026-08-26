// Edit tool (CC FileEditTool/prompt.ts + utils.ts) — exact string
// replacement with quote normalisation. Replaces the old line-range `update`
// — the new semantics mirror CC: identify the target by its surrounding text,
// not by line numbers (no more stale-line drift).
//
// `findActualString` matches the model's `old_string` against the on-disk
// file, falling back to normalised curly→straight quote comparison so a
// model that's been trained on straight quotes can still target curly-quoted
// source. `preserveQuoteStyle` mirrors the same normalisation back into
// `new_string` so a swap inside curly-quoted prose stays curly-quoted.
import fs from 'fs';
import { z } from 'zod';
import { lcTool, ToolMeta, InteractiveType } from '@/agents/core/tool.js';
import { writeFile } from '@/services/filesystem/filesystem.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';
import { resolveToolPath } from '../shared/paths.js';
import { loadConfig } from '@/config/index.js';
import { getPlansDirectory } from '@/utils/plans.js';

const LEFT_SINGLE_CURLY_QUOTE = '‘';
const RIGHT_SINGLE_CURLY_QUOTE = '’';
const LEFT_DOUBLE_CURLY_QUOTE = '“';
const RIGHT_DOUBLE_CURLY_QUOTE = '”';

function normalizeQuotes(s: string): string {
  return s
    .replaceAll(LEFT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(RIGHT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(LEFT_DOUBLE_CURLY_QUOTE, '"')
    .replaceAll(RIGHT_DOUBLE_CURLY_QUOTE, '"');
}

/** Match `searchString` inside `fileContent`. Exact first, then with curly-quote
 *  normalisation (so the model can target prose written with `"…"` even when
 *  it sees only straight quotes). Returns the actual substring in fileContent
 *  that matches, including the original quote characters, so the caller can
 *  splice the on-disk bytes back in unchanged. */
function findActualString(fileContent: string, searchString: string): string | null {
  if (fileContent.includes(searchString)) return searchString;
  const normalizedSearch = normalizeQuotes(searchString);
  const normalizedFile = normalizeQuotes(fileContent);
  const idx = normalizedFile.indexOf(normalizedSearch);
  if (idx === -1) return null;
  return fileContent.substring(idx, idx + searchString.length);
}

const OPENING_CONTEXT = new Set([' ', '\t', '\n', '\r', '(', '[', '{', '—', '–']);
function isOpeningContext(chars: string[], index: number): boolean {
  if (index === 0) return true;
  const prev = chars[index - 1];
  return prev !== undefined && OPENING_CONTEXT.has(prev);
}

function applyCurlyDoubleQuotes(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') out.push(isOpeningContext(chars, i) ? LEFT_DOUBLE_CURLY_QUOTE : RIGHT_DOUBLE_CURLY_QUOTE);
    else out.push(chars[i]!);
  }
  return out.join('');
}

function applyCurlySingleQuotes(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "'") {
      out.push(chars[i]!);
      continue;
    }
    const prev = i > 0 ? chars[i - 1] : undefined;
    const next = i < chars.length - 1 ? chars[i + 1] : undefined;
    const prevIsLetter = prev !== undefined && /\p{L}/u.test(prev);
    const nextIsLetter = next !== undefined && /\p{L}/u.test(next);
    if (prevIsLetter && nextIsLetter) {
      // Apostrophe in a contraction — right single curly.
      out.push(RIGHT_SINGLE_CURLY_QUOTE);
    } else {
      out.push(isOpeningContext(chars, i) ? LEFT_SINGLE_CURLY_QUOTE : RIGHT_SINGLE_CURLY_QUOTE);
    }
  }
  return out.join('');
}

/** When old_string was found via quote normalisation, apply the same
 *  curly-quote style to new_string so the edit preserves typography. */
function preserveQuoteStyle(oldString: string, actualOldString: string, newString: string): string {
  if (oldString === actualOldString) return newString;
  const hasDouble =
    actualOldString.includes(LEFT_DOUBLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_DOUBLE_CURLY_QUOTE);
  const hasSingle =
    actualOldString.includes(LEFT_SINGLE_CURLY_QUOTE) || actualOldString.includes(RIGHT_SINGLE_CURLY_QUOTE);
  let r = newString;
  if (hasDouble) r = applyCurlyDoubleQuotes(r);
  if (hasSingle) r = applyCurlySingleQuotes(r);
  return r;
}

const EDIT_DESCRIPTION =
  'Performs exact string replacements in files.\n\n' +
  'Usage:\n' +
  '- You must use your `Read` tool at least once in the conversation before editing. This tool will error if you attempt an edit without reading the file.\n' +
  '- When editing text from Read tool output, ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: line number + tab. Everything after that is the actual file content to match. Never include any part of the line number prefix in the old_string or new_string.\n' +
  '- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.\n' +
  '- Only use emojis if the user explicitly requests it. Avoid adding emojis to files unless asked.\n' +
  '- The edit will FAIL if `old_string` is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use `replace_all` to change every instance of `old_string`.\n' +
  '- Use `replace_all` for replacing and renaming strings across the file. This parameter is useful if you want to rename a variable for instance.';

const editSchema = z.object({
  file_path: z.string().describe('The absolute path to the file to modify.'),
  old_string: z.string().describe('The text to replace in the file. Must be unique unless replace_all is used.'),
  new_string: z.string().describe('The text to replace it with.'),
  replace_all: z
    .boolean()
    .optional()
    .default(false)
    .describe('Replace all occurrences of old_string in the file (default false — fail on non-unique match).'),
  noGit: z.boolean().optional().describe('If true, skip snapshot for this edit.'),
});

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const editTool = ToolMeta({
  displayKeys: ['file_path'],
  showDiff: true,
  mutates: true,
  interactive: InteractiveType.ToolApproval,
  riskLevel: 'medium',
})(
  lcTool(
    async ({ file_path, old_string, new_string, replace_all, noGit }, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const resolved = resolveToolPath(file_path, config);
      // Plan mode (CC `isPlanFile` parity): the only editable target is the
      // plan file. Anything else is blocked so plan mode stays read-only.
      if (config?.configurable?.mode === 'plan' && !resolved.startsWith(getPlansDirectory())) {
        return `[Blocked: plan mode allows editing only the plan file under ${getPlansDirectory()}]`;
      }
      let oldContent: string;
      try {
        oldContent = fs.readFileSync(resolved, 'utf-8');
      } catch {
        return `Error: file not found: ${resolved}. Use Read first.`;
      }
      const actual = findActualString(oldContent, old_string);
      if (actual === null) {
        return `Error: \`old_string\` not found in ${resolved}. Re-read the file to ensure the substring is current.`;
      }
      if (!replace_all) {
        const occurrences = (oldContent.match(new RegExp(escapeRegExp(actual), 'g')) ?? []).length;
        if (occurrences > 1)
          return `Error: \`old_string\` is not unique in ${resolved} (matched ${occurrences} times). Provide more context or set \`replace_all: true\`.`;
      }
      const finalNew = preserveQuoteStyle(old_string, actual, new_string);
      const next = replace_all ? oldContent.split(actual).join(finalNew) : oldContent.replace(actual, finalNew);
      // Transparent pre-edit snapshot (Hermes checkpoint parity) before the
      // file is rewritten — a failed snapshot never blocks the edit.
      if (loadConfig().checkpoints?.enabled) {
        try {
          const { getCheckpointManager } = await import('@/services/checkpoints/checkpoint-manager.js');
          await getCheckpointManager().ensureCheckpoint(config?.configurable?.cwd ?? process.cwd(), 'before edit');
        } catch {
          /* never block the edit */
        }
      }
      // Reuse the existing overwrite path — full-file snapshot / diff / line-ending
      // normalisation all live in filesystem.writeFile.
      const opts = noGit ? { noGit: true } : undefined;
      const result = await writeFile(resolved, next, sid, opts);
      // Track for fast-resume (CC `extractReadFilesFromMessages` parity — Edit
      // counts as access too, post-edit content re-attached after compaction).
      void import('@/services/session/read-state.js').then(({ recordAccess }) => recordAccess(sid, resolved));
      return (
        `[EDIT OK] ${resolved}\n` +
        `mode: ${replace_all ? 'replace_all' : 'replace'}\n` +
        `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n\n` +
        result.diff
      );
    },
    {
      name: 'edit',
      description: EDIT_DESCRIPTION,
      schema: editSchema,
    }
  )
);
