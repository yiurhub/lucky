// Grep (CC GrepTool/prompt.ts) — ripgrep-backed content search with a JS
// fallback for when `rg` is not on PATH. Same wire shape as CC: pattern +
// path/glob filters + content/files_with_matches/count output mode.
import fs from 'fs';
import { spawn } from 'child_process';
import { resolve } from 'path';
import fg from 'fast-glob';
import { z } from 'zod';
import { pathExists } from '../shared/paths.js';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';

const GREP_DESCRIPTION =
  'A powerful search tool built on ripgrep\n\n' +
  'Usage:\n' +
  '- ALWAYS use Grep for search tasks. NEVER invoke `grep` or `rg` as a Bash command. The Grep tool has been optimized for correct permissions and access.\n' +
  '- Supports full regex syntax (e.g., "log.*Error", "function\\s+\\w+")\n' +
  '- Filter files with glob parameter (e.g., "*.js", "**/*.tsx") or type parameter (e.g., "js", "py", "rust")\n' +
  '- Output modes: "content" shows matching lines, "files_with_matches" shows only file paths (default), "count" shows match counts\n' +
  '- Pattern syntax: Uses ripgrep (not grep) - literal braces need escaping (use `interface\\{\\}` to find `interface{}` in Go code)\n' +
  '- Multiline matching: By default patterns match within single lines only. For cross-line patterns like `struct \\{[\\s\\S]*?field`, use `multiline: true`';

const grepSchema = z.object({
  pattern: z.string().describe('The regular expression pattern to search for.'),
  path: z.string().optional().describe('File or directory to search in. Defaults to cwd.'),
  glob: z.string().optional().describe('Glob pattern filter (e.g. "*.js").'),
  output_mode: z
    .enum(['content', 'files_with_matches', 'count'])
    .default('files_with_matches')
    .describe('content: lines with matches; files_with_matches: paths only (default); count: per-file counts.'),
  '-A': z.number().int().min(0).optional().describe('Lines of context after each match.'),
  '-B': z.number().int().min(0).optional().describe('Lines of context before each match.'),
  '-C': z.number().int().min(0).optional().describe('Lines of context before and after each match.'),
  '-i': z.boolean().optional().describe('Case-insensitive search.'),
  head_limit: z.number().int().min(0).optional().describe('Cap on results (after filter). 0 = unlimited.'),
  multiline: z.boolean().optional().describe('Allow patterns to span multiple lines.'),
});

async function runRipgrep(
  args: string[],
  cwd: string
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    const child = spawn('rg', args, { cwd, shell: false });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c.toString('utf-8');
    });
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf-8');
    });
    child.on('error', () => resolve({ stdout, stderr: 'rg not available', exitCode: null }));
    child.on('close', (code) => resolve({ stdout, stderr, exitCode: code }));
  });
}

// JS fallback when ripgrep isn't installed. Slow but correct.
async function jsGrepFallback(args: z.infer<typeof grepSchema>, cwd: string): Promise<string> {
  const globRe = args.glob ? new RegExp(globToRegex(args.glob)) : null;
  const re = new RegExp(args.pattern, args['-i'] ? 'i' : '');
  const ctxA = args['-A'] ?? args['-C'] ?? 0;
  const ctxB = args['-B'] ?? args['-C'] ?? 0;
  const limit = args.head_limit ?? 0;
  const files = await fg('**/*', {
    cwd,
    onlyFiles: true,
    dot: false,
    suppressErrors: true,
    ignore: ['**/node_modules/**', '**/.git/**'],
  });
  const lines: string[] = [];
  let count = 0;
  for (const rel of files) {
    if (globRe && !globRe.test(rel)) continue;
    let text: string;
    try {
      text = await fs.promises.readFile(resolve(cwd, rel), 'utf-8');
    } catch {
      continue;
    }
    if (args.output_mode === 'files_with_matches') {
      if (re.test(text)) {
        lines.push(rel);
        if (limit && ++count >= limit) break;
      }
      continue;
    }
    const fileLines = text.split('\n');
    let fileCount = 0;
    for (let i = 0; i < fileLines.length; i++) {
      if (!re.test(fileLines[i])) continue;
      fileCount++;
      if (args.output_mode === 'count') continue;
      const start = Math.max(0, i - ctxB);
      const end = Math.min(fileLines.length, i + ctxA + 1);
      for (let k = start; k < end; k++) lines.push(`${rel}:${k + 1}:${fileLines[k]}`);
      lines.push('--');
    }
    if (args.output_mode === 'count' && fileCount) lines.push(`${rel}:${fileCount}`);
    if (limit && ++count >= limit) break;
  }
  return lines.join('\n');
}

function globToRegex(g: string): RegExp {
  // Tiny glob→regex: * → [^/]*, ? → [^/], ** → .*, escape the rest.
  let r = '';
  for (const ch of g) {
    if (ch === '*') r += '[^/]*';
    else if (ch === '?') r += '[^/]';
    else if (/[.+^$|(){}\\]/.test(ch)) r += `\\${  ch}`;
    else r += ch;
  }
  return new RegExp(`^${  r  }$`);
}

export const grepTool = ToolMeta({ displayKeys: ['pattern'], readOnly: true })(
  lcTool(
    async (args: z.infer<typeof grepSchema>, config?: any) => {
      const cwd = args.path ? resolve(args.path) : (config?.configurable?.cwd ?? process.cwd());
      if (!(await pathExists(cwd))) return `Error: path not found: ${cwd}`;
      const rgArgs: string[] = [args.pattern];
      if (args.glob) rgArgs.push('--glob', args.glob);
      if (args['-A']) rgArgs.push(`-A`, String(args['-A']));
      if (args['-B']) rgArgs.push(`-B`, String(args['-B']));
      if (args['-C']) rgArgs.push(`-C`, String(args['-C']));
      if (args['-i']) rgArgs.push('-i');
      if (args.multiline) rgArgs.push('--multiline', '--multiline-dotall');
      if (args.head_limit) rgArgs.push('--max-count', String(args.head_limit));
      if (args.output_mode === 'files_with_matches') rgArgs.push('-l');
      else if (args.output_mode === 'count') rgArgs.push('-c');
      else rgArgs.push('-n'); // content: show line numbers
      rgArgs.push('.'); // cwd

      const r = await runRipgrep(rgArgs, cwd);
      let out = r.stdout.trim();
      if (r.exitCode === null) {
        // rg missing — JS fallback path: walk files, line-scan with regex.
        out = (await jsGrepFallback(args, cwd)).trim();
      } else if (r.exitCode === 1 && !out) {
        return `No matches for "${args.pattern}".`;
      } else if (r.exitCode && r.exitCode > 1 && !out) {
        // rg error other than "no matches" — surface stderr
        return `rg error: ${r.stderr.trim() || `exit ${r.exitCode}`}`;
      }
      if (!out) return `No matches for "${args.pattern}".`;
      return out;
    },
    {
      name: 'grep',
      description: GREP_DESCRIPTION,
      schema: grepSchema,
    }
  )
);
