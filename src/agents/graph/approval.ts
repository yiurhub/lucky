/** Approval dialog: pre-compute the unified diff for a mutating file tool's
 *  proposed change so the user can see what runs before they say yes.
 *  Internal diff helpers (quote normalization, opening-context detection)
 *  are private to this module — only `computeApprovalDiff` is exported. */
import { readFile } from 'fs/promises';

/** Compute a unified diff previewing a mutating file tool's proposed change, so
 *  the approval dialog can show what is about to happen before it runs. Reads
 *  the current file (treated as empty when new/missing) and diffs it against
 *  the post-edit content derived from the tool args — `write`/`edit_persona`
 *  replace wholesale, `edit` splices `old_string`→`new_string` with quote
 *  normalization, `update` applies its line-range splice. Returns "" for tools
 *  or args we can't render, which the dialog reads as "no diff pane". */
export async function computeApprovalDiff(toolName: string, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : '';
  if (!path) return '';
  let oldContent = '';
  try {
    oldContent = await readFile(path, 'utf-8');
  } catch {
    /* new or unreadable file → diff against empty */
  }
  // Windows files are CRLF but the model's args are LF: diff against
  // normalized text, or every line shows as changed and old_string
  // matching fails silently.
  oldContent = oldContent.replace(/\r\n/g, '\n');
  let newContent: string;
  if (toolName === 'write' || toolName === 'edit_persona') {
    newContent = typeof args.content === 'string' ? args.content : '';
  } else if (toolName === 'edit') {
    const oldString = typeof args.old_string === 'string' ? args.old_string.replace(/\r\n/g, '\n') : '';
    const newString = typeof args.new_string === 'string' ? args.new_string : '';
    const actualOld = diffFindActualString(oldContent, oldString);
    if (!actualOld) return '';
    newContent = oldContent.replace(actualOld, diffPreserveQuoteStyle(oldString, actualOld, newString));
  } else if (toolName === 'update') {
    const startLine = typeof args.start_line === 'number' ? args.start_line : 0;
    const lines = typeof args.lines === 'number' ? args.lines : 0;
    const content = typeof args.content === 'string' ? args.content : '';
    const allLines = oldContent.split('\n');
    const before = allLines.slice(0, startLine).join('\n');
    const after = allLines.slice(startLine + lines).join('\n');
    newContent = (startLine > 0 ? before + '\n' : '') + content + (after ? '\n' + after : '');
  } else {
    return '';
  }
  // Stub local imports kept here so approval.ts stays self-contained; the
  // diff helper itself is a tiny CC-parity port.
  const { createPatch } = await import('diff');
  const patch = createPatch(path, oldContent, newContent, 'before', 'after');
  return patch;
}

/** Quote-style detection helpers for the `edit` tool's old_string → new_string
 *  splice. The diff patch renders whatever the model wrote verbatim, so we
 *  try common quote variants (curly double / curly single / straight) to
 *  match the user's editor. */
function diffNormalizeQuotes(s: string): string {
  return s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
}

function diffFindActualString(fileContent: string, searchString: string): string | null {
  if (fileContent.includes(searchString)) return searchString;
  const normalized = diffNormalizeQuotes(searchString);
  if (fileContent.includes(normalized)) return normalized;
  // Try substring / fuzzy match — find the first occurrence whose normalized
  // form equals the searchString's normalized form.
  const idx = fileContent.indexOf(normalized.slice(0, Math.min(normalized.length, 40)));
  return idx >= 0 ? fileContent.slice(idx, idx + normalized.length) : null;
}

function diffIsOpeningContext(chars: string[], i: number): boolean {
  // Heuristic: a { at a position surrounded by newlines / indent is likely an
  // opening context, not a literal embed in a string. Cheap, but avoids the
  // common false-positive where {curly} appears inside a Bash brace expansion.
  const before = chars.slice(Math.max(0, i - 1), i).join('');
  const after = chars.slice(i + 1, i + 2).join('');
  return /[\s\n]/.test(before) || /[\s\n]/.test(after);
}

function diffApplyCurlyDouble(s: string): string {
  const chars = s.split('');
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === '{' && diffIsOpeningContext(chars, i)) out += '“';
    else if (c === '}' && diffIsOpeningContext(chars, i)) out += '”';
    else out += c;
  }
  return out;
}

function diffApplyCurlySingle(s: string): string {
  const chars = s.split('');
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === '{' && diffIsOpeningContext(chars, i)) out += '‘';
    else if (c === '}' && diffIsOpeningContext(chars, i)) out += '’';
    else out += c;
  }
  return out;
}

function diffPreserveQuoteStyle(oldString: string, actualOldString: string, newString: string): string {
  // Detect quote style from oldString and apply matching normalization to
  // newString so the diff looks like the user expects.
  const hasDouble = /[“”]/.test(oldString) || /"/.test(oldString);
  const hasSingle = /[‘’]/.test(oldString) || /'/.test(oldString);
  let r = newString;
  if (hasDouble) r = diffApplyCurlyDouble(r);
  if (hasSingle) r = diffApplyCurlySingle(r);
  return r;
}
