// Read tool (CC FileReadTool/prompt.ts renderPromptTemplate verbatim).
// Renamed schema to align with CC: file_path (was path). line mode keeps
// startLine/lines (lucky's existing line-range API) — CC's offset/limit is
// byte-offset-based, not what lucky's filesystem layer returns. The cat -n
// line-numbered rendering is preserved verbatim.
import { z } from 'zod';
import { resolveToolPath } from '../shared/paths.js';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';
import { readFile, getFileSize, type ReadLinesResult } from '@/services/filesystem/filesystem.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';

const FILE_READ_MAX_LINES = 2000;

const readSchema = z.object({
  file_path: z.string().describe('The absolute path to the file to read.'),
  startLine: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Line-range mode: zero-based line index to start reading from. Must be paired with `lines`.'),
  lines: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Line-range mode: maximum number of lines to read. Must be paired with `startLine`.'),
  size: z.boolean().optional().describe('If true, return only the file size in bytes without reading any content.'),
});

const READ_DESCRIPTION =
  'Reads a file from the local filesystem. You can access any file directly by using this tool.\n' +
  'Assume this tool is able to read all files on the machine. If the User provides a path to a file assume that path is valid. It is okay to read a file that does not exist; an error will be returned.\n\n' +
  'Usage:\n' +
  '- The file_path parameter must be an absolute path, not a relative path\n' +
  `- By default, it reads up to ${FILE_READ_MAX_LINES} lines starting from the beginning of the file\n` +
  "- You can optionally specify a line offset and limit (especially handy for long files), but it's recommended to read the whole file by not providing these parameters\n" +
  '- When you already know which part of the file you need, only read that part. This can be important for larger files.\n' +
  '- Results are returned using cat -n format, with line numbers starting from 1\n' +
  '- Binary files are rejected with a size message — use a specialised skill (pdf, xlsx) for binary content. Non-UTF-8 text falls back to GBK on Windows.\n' +
  '- This tool can only read files, not directories. To read a directory, use the Bash tool with `ls`.\n' +
  "- Pagination via `more: startLine=N` still works; use `size: true` first if the file's size is unknown.";

export const readTool = ToolMeta({ displayKeys: ['file_path'], readOnly: true })(
  lcTool(
    async (args: z.infer<typeof readSchema>, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const path = resolveToolPath(args.file_path, config);
      const opts = {
        cwd: config?.configurable?.cwd as string | undefined,
        signal: config?.signal as AbortSignal | undefined,
      };
      if (args.size) return `${await getFileSize(path, sid, opts)} bytes`;

      // line mode — deliberately NOT recorded for fast-resume; a slice isn't
      // a complete file and re-attaching a snippet would mislead the model
      // after compaction. Full reads below are the only entry point.
      if (args.startLine !== undefined) {
        const r = (await readFile(path, sid, {
          ...opts,
          startLine: args.startLine,
          lines: args.lines,
        })) as ReadLinesResult;
        if (r.totalLines === 0) return `--- ${path} is empty ---`;
        const start = args.startLine ?? 0;
        const end = start + r.lines.length;
        // cat -n format: line numbers starting from 1 (per-file, not zero-based startLine).
        // Pipes are kept because lucky's read model is line-based not offset-byte.
        const numbered = r.lines.map((l, i) => `${String(start + i + 1).padStart(7)}| ${l}`).join('\n');
        return (
          `--- ${path} lines ${start}..${end - 1} of ${r.totalLines} ---\n` +
          `${numbered || '(empty)'}\n` +
          `--- ${r.lines.length} returned${r.hasMore ? ` | more: startLine=${end}` : ' | end'}`
        );
      }
      // full read
      try {
        const full = (await readFile(path, sid, opts)) as string;
        // Track for fast-resume (CC `extractReadFilesFromMessages` parity).
        void import('@/services/session/read-state.js').then(({ recordAccess }) => recordAccess(sid, path));
        return full;
      } catch {
        return `Not found: ${  path}`;
      }
    },
    {
      name: 'read',
      description: READ_DESCRIPTION,
      schema: readSchema,
    }
  )
);
