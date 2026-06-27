import { tool as lcTool } from "langchain";
import type { StructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { interrupt } from "@langchain/langgraph";
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { join } from "path";
import iconv from "iconv-lite";
import { writeFile, readFile, findFiles, getFileSize } from "@/services/filesystem.js";
import { searchMemory, addMemory as memAdd, getMemory as memGet, getMemoryHistory as memHistory, deleteMemory as memDelete, deleteAllMemories as memDeleteAll, updateMemory as memUpdate } from "@/services/memory.js";
import { searchWeb } from "@/services/websearch.js";
import { getPersona, getSessionPersona, writePersona } from "@/services/persona.js";
import { DEFAULT_SESSION } from "./state.js";
import type { Persona } from "@/config/schemas.js";
import type { ReadLinesResult } from "@/services/filesystem.js";

export enum InteractiveType {
  Ask = "ask",
  ToolApproval = "tool_approval",
}

// ── Tool-output soft caps ─────────────────────────────────────────────────────
// These are NOT schema-level caps — the LLM can still pass any `lines` value
// or any `content` size. They cap the *string that lands in the LLM's context*
// so a single tool call cannot blow the context window and force lossy
// compaction. The LLM is told (via the truncation marker + the tool
// description) exactly how to continue, e.g. "call read with startLine=N".
// bash already has an equivalent cap (maxBuffer: 1MB at tools.ts:53).
//
// Tune these in one place if your context window is very different from the
// default 64K (3:1 chars/tokens ratio → 192K char threshold at 75% — see
// src/agents/nodes.ts:328). Lower the numbers for smaller context windows.
const READ_LINE_SOFT_CAP = 500;          // max lines per read line-mode call
const READ_FULL_SOFT_CAP_CHARS = 100_000; // max chars per read full-mode call

/** Per-tool rendering metadata consumed by the TUI and agent graph. */
export interface ToolMeta {
  /** Keys from tool args to extract as a display label. E.g. `["command"]` shows `● bash (npx tsc)`. */
  displayKeys: string[];
  /** If true, render the tool result as a highlighted diff. Used by `write`. */
  showDiff?: boolean;
  /** Approval risk level. "high" triggers an explicit confirm prompt in interactive mode. */
  riskLevel?: "low" | "medium" | "high";
  /** When set, the tool requires user interaction before completing. */
  interactive?: InteractiveType;
  /** If true, render actual execution time as a footer below the tool result.
   *  Measured by the adapter between tool_start and tool_end events. */
  timing?: boolean;
}

export const toolMeta: Record<string, ToolMeta> = {};

/** Register ToolMeta onto a LangChain tool, auto-inserting into toolMeta map */
const ToolMeta = (meta: ToolMeta) => <T extends { name: string }>(tool: T): T => {
  toolMeta[tool.name] = meta;
  return tool;
};

function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString("utf-8");
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes("\ufffd")) return utf8;
  try { return iconv.decode(buf, "gbk"); } catch { return utf8; }
}

// Locate Git Bash on Windows. The repo is Windows-first (CLAUDE.md) and a
// number of portable Unix tools (rm, cp, mkdir, unzip, sed) are not
// available in cmd.exe — the default shell Node picks up via `shell:true`
// on win32. Without this fallback, every command that relies on a POSIX
// builtin fails with "'rm' is not recognized as an internal or external
// command" or similar. We probe the two most common install paths and
// return the first hit; otherwise we leave spawn's shell-true behaviour
// alone (cmd.exe). Mirrors the convention already used in
// src/services/live2d.ts:17 for `unzip`.
function findGitBash(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const candidates = [
    process.env["SHELL"],                                                            // honour explicit user override
    join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Git", "bin", "bash.exe"),
    join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "bin", "bash.exe"),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return undefined;
}

export const bashTool = ToolMeta({ displayKeys: ["command"], timing: true })(lcTool(
  async ({ command }: { command: string }) => {
    // On Windows, prefer Git Bash so POSIX tools (rm, cp, mkdir, unzip,
    // sed, …) work as the LLM expects. Git Bash already uses UTF-8, so
    // we skip the chcp 65001 prefix that cmd.exe would need. When Git
    // Bash is missing we fall back to cmd.exe and keep the chcp prefix
    // so non-ASCII output is still decodable downstream.
    const isWin = process.platform === "win32";
    const bashPath = isWin ? findGitBash() : undefined;
    const finalCmd = isWin && bashPath ? command : (isWin ? `chcp 65001 > nul && ${command}` : command);
    const r = spawnSync(finalCmd, [], {
      shell: bashPath ?? true,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      encoding: "buffer",
      windowsVerbatimArguments: false,
    });
    const stdout = r.stdout ? decodeBuffer(r.stdout) : "";
    const stderr = r.stderr ? decodeBuffer(r.stderr) : "";
    // Surface non-zero exits so the LLM can react (e.g. retry, fall
    // back, or escalate). Without this, a `rm` failure looks identical
    // to success — the LLM only learns something went wrong when the
    // next read returns a file that should have been deleted.
    const exitNote = r.status !== 0 ? `\n[exit code: ${r.status}${r.signal ? `, signal: ${r.signal}` : ""}]` : "";
    return (stdout || "") + (stderr ? "\n" + stderr : "") + exitNote || "(no output)";
  },
  {
    name: "bash",
    description:
      "Execute an arbitrary shell command in the workspace environment. " +
      "The command runs synchronously with a 30-second timeout and up to 1 MB of output. " +
      "Both stdout and stderr are captured and returned; non-zero exits are surfaced as `[exit code: N]`. " +
      "Use this tool for filesystem operations (mkdir, mv, cp, rm), package management (npm, pip, cargo), " +
      "git commands, build/run/test invocations, and any CLI utilities. " +
      "On Windows the tool auto-prefers Git Bash (Program Files/Git/bin/bash.exe) so POSIX tools like " +
      "`rm`, `cp`, `mkdir`, and `unzip` work as expected; it falls back to cmd.exe (with chcp 65001 for UTF-8) " +
      "if Git Bash is not installed. " +
      "Do NOT use for reading/writing files — prefer the read/write tools. " +
      "Do NOT use for scheduling, waiting, or recurring tasks — use cron_add. " +
      "Do NOT use with sleep, timeout loops, or any indefinite wait. " +
      "Commands requiring interactive input (ssh, vim, sudo) will hang until the timeout.",
    schema: z.object({
      command: z
        .string()
        .describe(
          "The shell command to execute. Can include pipes, redirects, and chaining operators. " +
            "Must be a single, self-contained command string. " +
            "Prefer absolute paths. Avoid interactive or long-running commands. " +
            "For scheduling use cron_add, not bash with sleep.",
        ),
    }),
  },
));

// --- unified read tool: full / line-range / size ---
// Row-based only. Byte-range reads were removed — the LLM thinks in lines.
const readSchema = z.object({
  path: z.string().describe("Absolute or relative path to the file to read."),
  startLine: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Zero-based line index to start reading from. Must be paired with lines for line-range mode."),
  lines: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Maximum number of lines to read. Must be paired with startLine for line-range mode."),
  size: z
    .boolean()
    .optional()
    .describe("If true, return only the file size in bytes without reading any content."),
});

export const readTool = ToolMeta({ displayKeys: ["path"] })(lcTool(
  async (args: z.infer<typeof readSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    if (args.size) return `${getFileSize(args.path)} bytes`;

    // line mode
    if (args.startLine !== undefined) {
      const r = readFile(args.path, sid, { startLine: args.startLine, lines: args.lines }) as ReadLinesResult;
      // Empty file: bail early with a single, unambiguous line so the LLM
      // doesn't try to parse a header like `lines 0..-1 of 0`.
      if (r.totalLines === 0) return `--- ${args.path} is empty ---`;
      const start = args.startLine ?? 0;
      // Soft cap: never let the LLM see more than READ_LINE_SOFT_CAP lines
      // in one tool result. Without this, a single read can blow the
      // context window and trigger lossy compaction (see
      // src/agents/nodes.ts:345-366 — `compactMessages` replaces past
      // tool results with a 2000-char LLM summary). The truncation marker
      // tells the model exactly how to continue.
      const allLines = r.lines;
      const cap = Math.min(allLines.length, READ_LINE_SOFT_CAP);
      const visibleLines = allLines.slice(0, cap);
      const dropped = allLines.length - visibleLines.length;
      const end = start + visibleLines.length;
      // Fixed-width line numbers + pipe separator: easy for the LLM to
      // parse, and the pipe character almost never appears at column 8 in
      // real source code (so it won't be confused with TS type
      // annotations, dict literals, or `1: foo` Python/Go snippets the
      // way the old `${n}: ${l}` prefix was).
      const numbered = visibleLines.map((l, i) => `${String(start + i).padStart(7)}| ${l}`).join("\n");
      const more = r.hasMore || dropped > 0;
      let out = `--- ${args.path} lines ${start}..${end - 1} of ${r.totalLines} ---\n` +
                `${numbered || "(empty)"}\n` +
                `--- ${visibleLines.length} returned${more ? ` | more: startLine=${end}` : " | end"}`;
      if (dropped > 0) {
        out += `\n[... output truncated: ${dropped} more line(s) from this read were dropped (READ_LINE_SOFT_CAP=${READ_LINE_SOFT_CAP}). Call read with startLine=${end} to continue.]`;
      }
      return out;
    }
    // full read
    try {
      const text = readFile(args.path, sid) as string;
      // Soft cap on full-read output. Long single-line files (minified JS,
      // base64 blobs) blow the context window just as badly as multi-line
      // files; this catches them too. The truncation marker points the
      // LLM to line-mode read for the rest.
      if (text.length > READ_FULL_SOFT_CAP_CHARS) {
        return text.slice(0, READ_FULL_SOFT_CAP_CHARS) +
          `\n\n[... output truncated at ${READ_FULL_SOFT_CAP_CHARS} chars (file is ${text.length} chars). Use line-mode read (startLine+lines) to see the rest.]`;
      }
      return text;
    } catch { return "Not found: " + args.path; }
  },
  {
    name: "read",
    description:
      "Read the contents of a file from the workspace. Supports two reading modes: " +
      "(1) Line-range read — read starting from a 0-based line index for a specified number of lines. " +
      "Prefer this mode for any non-trivial file; the returned line numbers are the ONLY safe source of truth for subsequent `write` startLine values, " +
      "because line indices drift after every edit and any cached/guessed number risks misalignment.\n" +
      "(2) Full read — read the entire file at once (default when startLine is omitted). " +
      "Also supports size-only mode to check file size without reading content. " +
      "Binary files are returned as UTF-8 text; non-UTF-8 content is automatically decoded (GBK fallback). " +
      "Use this tool to inspect file contents, investigate errors, review code, or check configuration. " +
      "Returns line numbers for line-mode reads and includes a summary footer with total lines and whether more content is available.\n\n" +
      "Append-to-end-of-file recipe: after a read, the footer's `lines 0..N-1 of M` gives you `M` (totalLines). " +
      "To append, call `write(path, content, startLine=M, lines=0)` — never use full-overwrite mode to 'append'.\n\n" +
      "Output limits (soft caps — the LLM still sees the marker, not the dropped content): " +
      "line-mode returns at most " + READ_LINE_SOFT_CAP + " lines per call; full-mode returns at most " +
      READ_FULL_SOFT_CAP_CHARS + " chars per call. When truncated, the result includes " +
      "`more: startLine=N` (line-mode) or an explicit " +
      "`[... output truncated at N chars ... Use line-mode read to see the rest]` " +
      "marker (full-mode). Pagination: call read again with that startLine to continue. " +
      "Use `size: true` first if you don't know how big the file is.",
    schema: readSchema,
  },
));

// --- unified write tool: full / line-range replace ---
// Row-based only. Local edits are expressed as "replace lines [startLine,
// startLine + lines) with new content" — there is no byte-offset or append
// mode. Trailing newlines in `content` are the caller's responsibility (raw
// splice, matching the previous byte-offset semantics).
//
// `mode` is the explicit, preferred form (overwrite | insert | replace).
// Without it we fall back to the legacy startLine/lines inference so
// existing callers keep working — but the moment the LLM picks `mode` the
// schema refuses any inconsistent args. This mirrors Claude Code's
// split between Write and Edit: two tools with disjoint intents instead
// of one tool whose intent depends on which optional fields happen to
// be filled in.
const writeSchema = z
  .object({
    path: z
      .string()
      .describe("Absolute or relative path to the file to write. Parent directories are created automatically if missing."),
    content: z
      .string()
      .describe("The text content to write. In overwrite mode, replaces the file. In insert mode, is spliced in at startLine. In replace mode, replaces [startLine, startLine+lines). Use empty string to clear the file."),
    mode: z
      .enum(["overwrite", "insert", "replace"])
      .optional()
      .describe(
        "EXPLICIT mode — strongly preferred over startLine/lines inference. " +
        "Pick one and the schema will reject any inconsistent args. " +
        "'overwrite': replace the entire file with `content` (parent dirs created). " +
        "'insert': splice `content` in at `startLine` without removing any existing lines (`lines` must be 0 or omitted). This is the correct way to append: read totalLines first, then mode='insert' startLine=totalLines. " +
        "'replace': replace existing lines [startLine, startLine+lines) with `content`. " +
        "If omitted, falls back to legacy inference: startLine+lines → replace, neither → overwrite, lines=0 → insert.",
      ),
    startLine: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("0-based line index where the replacement/insertion begins. Required for `insert` and `replace` modes. Ignored by `overwrite`."),
    lines: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Number of existing lines to replace. For `replace` mode this must be >= 1. For `insert` mode it must be 0 or omitted. Ignored by `overwrite`."),
    noGit: z
      .boolean()
      .optional()
      .describe("If true, skip automatic git commit for this write. Use for temporary or intermediate files."),
  })
  .refine(
    (a) => {
      // Explicit mode: each mode has a strict arg shape.
      if (a.mode !== undefined) {
        if (a.mode === "overwrite") {
          return a.startLine === undefined && a.lines === undefined;
        }
        if (a.mode === "insert") {
          return a.startLine !== undefined && a.lines !== undefined && a.lines === 0;
        }
        if (a.mode === "replace") {
          return a.startLine !== undefined && a.lines !== undefined && a.lines >= 1;
        }
      }
      // Legacy inference: startLine+lines both → replace (including
      // lines=0 = insert at startLine). Both omitted → overwrite.
      return (a.startLine === undefined) === (a.lines === undefined);
    },
    {
      message:
        "Inconsistent write args. Either pass `mode` explicitly (overwrite | insert | replace) with the matching startLine/lines shape, " +
        "OR supply startLine+lines together (or omit both) for legacy inference. " +
        "mode='overwrite' forbids startLine/lines. " +
        "mode='insert' requires startLine and lines=0. " +
        "mode='replace' requires startLine and lines>=1.",
    },
  );

export const writeTool = ToolMeta({ displayKeys: ["path"], showDiff: true })(lcTool(
  async (args: z.infer<typeof writeSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    // Resolve the effective mode. Explicit `mode` wins; otherwise infer
    // from startLine/lines (legacy). We always materialise startLine/lines
    // for the underlying writeFile() so the rest of the tool body doesn't
    // have to branch on mode again.
    const explicitMode = args.mode;
    const inferredMode: "overwrite" | "insert" | "replace" =
      args.startLine !== undefined && args.lines !== undefined
        ? (args.lines === 0 ? "insert" : "replace")
        : "overwrite";
    const mode = explicitMode ?? inferredMode;
    const opts: { startLine?: number; lines?: number; noGit?: boolean } = {};
    if (mode !== "overwrite") {
      opts.startLine = args.startLine;
      opts.lines = mode === "insert" ? 0 : args.lines;
    }
    if (args.noGit) opts.noGit = true;

    const result = await writeFile(args.path, args.content, sid, opts);

    // No soft cap on the returned diff. The user wants the full diff
    // visible (frontend and otherwise); trimming at the tool boundary
    // would force them to fall back to `lucky diff` / `read` just to
    // confirm an edit landed correctly.
    const diffOut = result.diff;
    // Lead with a state-transition header so the LLM can verify the
    // edit landed where it intended and refresh its mental model of
    // line indices for the next call. Without this, the diff alone is
    // easy to misread — especially for repetitive files where the
    // same line appears multiple times — and the LLM is prone to
    // drifting line numbers between edits.
    const rangePart = mode === "overwrite"
      ? "(no startLine)"
      : mode === "insert"
        ? `startLine=${args.startLine} (pure insert)`
        : `startLine=${args.startLine} | lines=${args.lines}`;
    const snapPart = result.snapshotVersion !== undefined
      ? `snapshot: v${result.snapshotVersion} (sha1=${result.snapshotHash?.slice(0, 8)})`
      : "snapshot: skipped (noGit)";
    return `[WRITE OK] ${args.path}\n` +
      `mode: ${mode}${args.mode === undefined ? " (inferred from startLine/lines)" : ""} | ${rangePart}\n` +
      `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n` +
      `${snapPart}\n` +
      `next-edit reminder: line indices drift after every edit — call \`read\` again before any subsequent \`write\` on this file.\n\n` +
      diffOut;
  },
  {
    name: "write",
    description:
      "Write content to a file in the workspace. PREFER THE EXPLICIT `mode` PARAMETER — it disambiguates intent and the schema refuses any inconsistent args. " +
      "Three modes, mutually exclusive:\n" +
      "• mode='overwrite' — replace the entire file with `content`. Use for creating a new file OR replacing all of an existing file. Do NOT use this to 'append' — it wipes the file first. `startLine`/`lines` MUST be omitted.\n" +
      "• mode='insert' — splice `content` in at `startLine` without removing any existing lines. This is the correct way to append: read totalLines first, then write(path, content, mode='insert', startLine=totalLines, lines=0). `lines` MUST be 0.\n" +
      "• mode='replace' — replace existing lines [startLine, startLine+lines) with `content`. `lines` MUST be >= 1. Use this for surgical edits.\n\n" +
      "If `mode` is omitted, the tool falls back to legacy inference (startLine+lines → replace; lines=0 → insert; neither → overwrite) — kept for backwards compatibility only.\n\n" +
      "Decision rule (read carefully — most write-tool mistakes are caused by skipping it):\n" +
      "• Creating a new file → mode='overwrite'.\n" +
      "• Replacing the whole file → mode='overwrite'.\n" +
      "• Modifying one or more specific lines → mode='replace'.\n" +
      "• Inserting new content without removing existing lines → mode='insert'.\n" +
      "• Appending to end of file → mode='insert' with startLine=totalLines.\n\n" +
      "Workflow for editing an existing file you haven't read this turn:\n" +
      "1. Call `read` (line-mode) to refresh the file's line numbers — line indices drift after every edit.\n" +
      "2. Plan the edit using the returned line numbers.\n" +
      "3. Call `write` with the matching mode and startLine/lines.\n" +
      "4. Optionally call `read` again to verify the result before continuing.\n\n" +
      "Large files / long content: a single write call is bounded by your output token limit. " +
      "If a payload would exceed it, write the file in chunks via repeated mode='insert' appends " +
      "(read totalLines, write, then re-read for the next startLine). Do NOT try to fit an entire " +
      "large file into one `content` string — partial output gets silently truncated and leaves a broken file.\n\n" +
      "Each write is saved as a versioned snapshot for rollback unless `noGit` is set. " +
      "Parent directories are created as needed. " +
      "Line endings: emit each line of `content` with a trailing `\\n` (LF). For CRLF files (Windows), " +
      "the tool normalizes your output to match the file's existing ending — bare `\\n` becomes `\\r\\n` automatically. " +
      "Auto-terminator at the splice boundary: if `content` does not end with `\\n` AND there is more file content after " +
      "the splice region, the tool inserts a matching line terminator between your text and the next kept line so they " +
      "don't glue together. For end-of-file splices or pure inserts no terminator is added — pass a trailing " +
      "newline explicitly if you need one.\n\n" +
      "Examples:\n" +
      "• Append at end of a 120-line file (explicit mode): read → totalLines=120 → write(path, content, mode='insert', startLine=120, lines=0).\n" +
      "• Replace line 5 (0-based) with `console.log('x')`: write(path, \"console.log('x')\\n\", mode='replace', startLine=5, lines=1).\n" +
      "• Delete line 5: write(path, \"\", mode='replace', startLine=5, lines=1) — original line terminator preserved.\n" +
      "• Insert a function before line 10 without removing anything: write(path, body, mode='insert', startLine=10, lines=0).",
    schema: writeSchema,
  },
));

export const findTool = ToolMeta({ displayKeys: ["keyword"] })(lcTool(
  async ({ keyword }: { keyword: string }) => {
    const files = await findFiles(keyword);
    const sep = process.platform === "win32" ? "\\" : "/";
    return files.filter((f: string) => !f.includes(`${sep}.git`)).join("\n") || "No matches";
  },
  {
    name: "find",
    description:
      "Search the workspace for files matching a keyword in their path or name. " +
      "Returns a newline-separated list of matching file paths. " +
      "Git metadata directories (/.git) are excluded from results. " +
      "Use this tool to locate files by name pattern, discover project structure, " +
      "or find relevant source files without knowing the exact path. " +
      "The keyword is matched case-insensitively against file names and directory paths. " +
      "For full-text content search, use bash with grep/rg instead.",
    schema: z.object({
      keyword: z.string().describe("Keyword to match against file names and paths (case-insensitive)."),
    }),
  },
));

export const memorySearchTool = ToolMeta({ displayKeys: ["query"] })(lcTool(
  async ({ query }: { query: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { results } = await searchMemory(sid, query, 5);
    return results.map((r) => `[${r.id}] ${r.memory}`).join("\n") || "No memories";
  },
  {
    name: "memory_search",
    description:
      "Search the agent's long-term memory for entries relevant to the given query. " +
      "Returns up to 5 of the most semantically relevant results, each prefixed with a truncated ID. " +
      "Memory is scoped to the current session, ensuring isolation between different conversations or projects. " +
      "Use this tool to recall past user preferences, decisions, task context, or any information " +
      "previously stored via memory_add. Ideal for maintaining continuity across multi-turn interactions " +
      "without the user needing to repeat themselves. " +
      "The IDs returned here are the entry point for memory_view (read), memory_update (edit), and " +
      "memory_delete (remove) — call this first when you need a specific entry's id.",
    schema: z.object({
      query: z
        .string()
        .describe(
          "Natural language query to search memory with. Be specific about the information you want to recall. " +
            "For example: 'user's preferred coding style' or 'database connection details discussed earlier'.",
        ),
    }),
  },
));

export const memoryAddTool = ToolMeta({ displayKeys: ["content"] })(lcTool(
  async ({ content }: { content: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const result = await memAdd(sid, content);
    const count = result.results.length;
    return count === 0
      ? "Memory save failed"
      : `Saved ${count} ${count === 1 ? "memory" : "memories"}: ${result.results.map((r) => r.id).join(", ")}`;
  },
  {
    name: "memory_add",
    description:
      "Persist information to the agent's long-term memory for later recall. " +
      "Stored entries are scoped to the current session and can be retrieved via memory_search. " +
      "Use this tool to save user preferences (e.g., preferred languages, Personal attribute kv, quest conclusion), " +
      "important decisions made during the conversation, context that should carry across sessions, " +
      "or any facts the user has explicitly asked you to remember. " +
      "Each entry is assigned a unique ID and returned with a confirmation message. " +
      "Avoid storing transient information or large data blobs — keep entries concise and fact-oriented.",
    schema: z.object({
      content: z
        .string()
        .describe(
          "The information to store. Should be a clear, self-contained statement or fact. " +
            "For example: 'User prefers TypeScript over JavaScript' or 'The production database host is db-prod.internal:5432'.",
        ),
    }),
  },
));

export const memoryUpdateTool = ToolMeta({ displayKeys: ["id", "content"] })(lcTool(
  async ({ id, content }: { id: string; content: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const newId = await memUpdate(sid, id, content);
    return newId ? `Memory updated. New ID: ${newId}` : "Memory update failed";
  },
  {
    name: "memory_update",
    description:
      "Update an existing memory entry. Since memories are immutable, this creates a new entry " +
      "with the updated content while soft-deleting the old one. " +
      "The updated entry is scoped to the current session and will appear in future memory_search results. " +
      "Use this tool to correct outdated information or refine previously stored memories. " +
      "If you don't have the id, call memory_search first — this tool requires a specific id. " +
      "Returns the new memory ID on success.",
    schema: z.object({
      id: z
        .string()
        .describe("The ID of the existing memory entry to update. First call memory_search to obtain an id if you don't have one."),
      content: z
        .string()
        .describe("The new, updated content to replace the existing memory entry. " +
          "Should be a clear, self-contained statement or fact."),
    }),
  },
));

export const memoryDeleteTool = ToolMeta({ displayKeys: ["id"] })(lcTool(
  async ({ id }: { id?: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    // No id → drop every memory for this session (the previous
    // memory_delete_all tool, folded in here to avoid a second tool
    // competing for the same verb).
    if (!id) {
      const ok = await memDeleteAll(sid);
      return ok ? "All memories for this session deleted" : "Failed to delete memories";
    }
    const ok = await memDelete(sid, id);
    return ok ? `Memory ${id} deleted` : `Memory ${id} not found or deletion failed`;
  },
  {
    name: "memory_delete",
    description:
      "Delete a memory entry. Pass `id` to remove a single entry, or omit `id` " +
      "to drop every memory for the current session. A single delete soft-deletes " +
      "the entry (it stays in storage but disappears from search); a session-wide " +
      "delete cannot be undone. To delete a specific entry, call memory_search first to get the id.",
    schema: z.object({
      id: z
        .string()
        .optional()
        .describe("ID of the memory entry to delete. Omit to delete every memory for the current session. First call memory_search to obtain an id if you don't have one."),
    }),
  },
));

export const memoryViewTool = ToolMeta({ displayKeys: ["id", "action"] })(lcTool(
  async ({ id, action }: { id: string; action?: "get" | "history" }) => {
    if (action === "history") {
      const entries = await memHistory(id);
      return entries.length
        ? entries.map((e: any) => `[${e.action}] ${String(e.newValue || e.previousValue || "").slice(0, 200)}`).join("\n")
        : "No history for this memory";
    }
    const item = await memGet(id);
    return item ? `[${item.id}] ${item.memory}` : "Memory not found";
  },
  {
    name: "memory_view",
    description:
      "Read a single memory entry by its ID, with two actions: " +
      "action='get' (default) returns the current content; action='history' returns the change log " +
      "(create/update/delete events for that entry). " +
      "If you don't have the id, call memory_search first — this tool requires a specific id, " +
      "not a query. Use this when you already know which entry you want to inspect; " +
      "for query-based recall use memory_search instead.",
    schema: z.object({
      id: z
        .string()
        .describe(
          "The ID of the memory entry to read. First call memory_search to obtain an id if you don't have one.",
        ),
      action: z
        .enum(["get", "history"])
        .optional()
        .describe(
          "'get' returns the current content of the entry; 'history' returns its change log. Defaults to 'get'.",
        ),
    }),
  },
));

// --- cron tool ---
export const cronAddTool = ToolMeta({ displayKeys: ["name", "cron"] })(lcTool(
  async ({ name, cron, task, runOnce }: { name: string; cron: string; task: string; runOnce?: boolean }, config?: any) => {
    const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
    const { addCronJob } = await import("@/services/cron.js");
    const id = await addCronJob(name, cron, task, sid, runOnce);
    const now = new Date().toISOString();
    return `Cron job created — id: ${id} | name: ${name} | schedule: ${cron} | created: ${now}` + (runOnce ? " | one-shot" : "");
  },
  {
    name: "cron_add",
    description:
      "Schedule a recurring or one-shot task using a cron expression. " +
      "The task is a natural language prompt that the agent will execute at each scheduled interval. " +
      "Jobs are persisted and survive process restarts. " +
      "Supports standard 5-field cron syntax (minute, hour, day-of-month, month, day-of-week). " +
      "Set runOnce to true for one-shot tasks that are automatically deleted after their first execution. " +
      "Use this tool for periodic checks (e.g., daily health monitoring, hourly data refresh), " +
      "scheduled notifications, deferred one-off tasks, or any time-based automation. " +
      "Each job is scoped to the current session. Returns a unique job ID for tracking and cancellation.",
    schema: z.object({
      name: z
        .string()
        .describe("A unique, human-readable name for the cron job. Used for identification in logs and management."),
      cron: z
        .string()
        .describe(
          "Standard 5-field cron expression. Format: minute hour day-of-month month day-of-week. " +
            "Examples: '0 9 * * *' (daily at 9:00 AM), '*/5 * * * *' (every 5 minutes), " +
            "'0 0 1 * *' (midnight on the first of each month). " +
            "Day-of-week: 0-6 (Sunday=0). Supports */step, ranges (1-5), and lists (1,3,5).",
        ),
      task: z
        .string()
        .describe(
          "The natural language prompt for the agent to execute at each interval. " +
            "Describe what the agent should do as you would in a conversation. " +
            "For example: 'Check the /logs directory for any error files created in the last hour and summarize findings'.",
        ),
      runOnce: z
        .boolean()
        .optional()
        .describe(
          "If true, the job is automatically deleted after its first successful execution. " +
            "Useful for deferred one-off tasks. Defaults to false (recurring).",
        ),
    }),
  },
));


// --- skills tool ---
export const skillTool = ToolMeta({ displayKeys: ["name"] })(lcTool(
  async ({ name }: { name: string }) => {
    const { load, list } = await import("@/services/skill.js");
    const prompt = await load(name);
    if (!prompt) {
      const installed = await list();
      return `Skill "${name}" not found. Available: ${installed.map((s: any) => s.name).join(", ") || "(none)"}`;
    }
    return prompt;
  },
  {
    name: "skill",
    description:
      "Load an installed skill's full content into the current conversation context. " +
      "Returns the complete SKILL.md prompt for the named skill, giving the agent access to its " +
      "specialized knowledge, workflows, and tool integrations. " +
      "Use this tool when the user asks to use or activate a specific skill, " +
      "or when a task requires capabilities provided by an installed skill. " +
      "If the skill is not found, a list of installed skills is returned.",
    schema: z.object({
      name: z
        .string()
        .describe("The name of the installed skill to load. E.g., 'skill-creator', 'pdf', 'xlsx'."),
    }),
  },
));

// --- task tool ---
export const taskAddTool = ToolMeta({ displayKeys: ["name"] })(lcTool(
  async ({ name, description }: { name: string; description: string }, config?: any) => {
    const { createTask } = await import("@/services/task.js");
    // Pass RunnableConfig directly — task service extracts sessionId + threadId
    const task = await createTask(config, name, description);
    const now = new Date().toISOString();
    return `Task created — id: ${task.id} | name: ${task.name} | status: ${task.status} | created: ${now}`;
  },
  {
    name: "task_add",
    description:
      "Create a new task in the task queue for structured work tracking. " +
      "Tasks follow a lifecycle state machine: pending → running → paused → pending (resume), " +
      "or pending → cancelled, or running → completed/failed. " +
      "Each task is automatically scoped to the current session (derived from runtime config) " +
      "and assigned a unique ID for subsequent lifecycle operations. " +
      "Use this tool when the user asks to create a task, schedule work, set up a tracker, " +
      "or organize a unit of work that needs explicit lifecycle management. " +
      "Tasks persist across conversations within the same session and can be listed, " +
      "started, paused, resumed, completed, cancelled, or deleted via the task service. " +
      "Returns a JSON object with the task ID, status (initially 'pending'), and name.",
    schema: z.object({
      name: z
        .string()
        .describe(
          "A concise, human-readable name for the task. " +
            "This serves as the primary identifier in task listings and status reports. " +
            "Be specific and actionable. For example: 'Refactor auth middleware', " +
            "'Add unit tests for UserService', or 'Review PR #42'.",
        ),
      description: z
        .string()
        .describe(
          "Detailed description of what the task involves. " +
            "Use this for requirements, context, or acceptance criteria. " +
            "If the task is simple, repeat the name or leave a short note.",
        ),
    }),
  },
));

// --- ask tool ---
export const askTool = ToolMeta({ displayKeys: ["message"], interactive: InteractiveType.Ask })(lcTool(
  async ({ message, options, allowCustom }: { message: string; options: string[]; allowCustom?: boolean }) => {
    // Trigger interrupt — user's selection is returned as the tool result
    const choice = interrupt({
      type: "ask",
      message,
      options,
      allowCustom: allowCustom ?? false,
    }) as { selected?: number; custom?: string };

    if (choice?.custom) return choice.custom;
    if (choice?.selected != null) return options[choice.selected] ?? options[0];
    return options[0];
  },
  {
    name: "ask",
    description:
      "Ask the user a question with predefined options. Use this when you need human input before proceeding. " +
      "The 'message' explains what you need. 'options' is a list of choices. " +
      "Set 'allowCustom' to true if the user can provide their own answer. " +
      "Returns the user's selected option text (or custom input). " +
      "Use this for: confirming destructive actions, choosing between approaches, clarifying ambiguous requests.",
    schema: z.object({
      message: z.string().describe("The question or prompt to show the user. Be clear about what you need."),
      options: z.array(z.string()).describe("List of choices for the user. First option is always 'Yes' / 'Approve' style if confirming."),
      allowCustom: z.boolean().optional().describe("If true, the user can type a custom response instead of picking from options."),
    }),
  },
));

// --- web search tool ---
export const webSearchTool = ToolMeta({ displayKeys: ["query"], timing: true })(lcTool(
  async ({ query, limit }: { query: string; limit?: number }) => {
    try {
      const results = await searchWeb(query, limit);
      if (results.length === 0) return `No results for "${query}".`;
      // Format as a flat list the LLM can quote/cite directly.
      return results
        .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
        .join("\n\n");
    } catch (e: any) {
      // Surface the failure cleanly so the LLM can decide to retry or
      // fall back to other sources.
      return `websearch failed: ${e.message ?? e}`;
    }
  },
  {
    name: "web_search",
    description:
      "Search the public web for current information. Use this when the answer requires " +
      "facts you cannot know from local files or memory (recent events, public docs, lookups " +
      "by topic). Returns the top results as numbered entries with title, URL, and snippet. " +
      "Cite the URL of any fact you repeat back to the user. Do NOT use this for code-search " +
      "inside the workspace — use the `find` / `bash` / `read` tools instead.",
    schema: z.object({
      query: z
        .string()
        .describe(
          "The search query. Use concrete nouns and named entities; " +
            "for multi-part questions prefer one focused query per call over a vague compound.",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Maximum number of results to return. Defaults to 8; cap at 20."),
    }),
  },
));

/** Persist edits to the current session's persona.json. Resolves the
 *  persona from `configurable.sessionId` so unattended invocations (cron
 *  / task) still target the right file. Any of the editable fields can
 *  be omitted — the tool merges over the on-disk persona and writes the
 *  result back. `id` is always preserved (the LLM cannot rename files
 *  by accident). */
const editPersonaSchema = z
  .object({
    name: z.string().min(1).optional(),
    character: z.string().min(1).optional(),
    traits: z.array(z.string()).optional(),
    voice: z.string().optional(),
    emotionVector: z.array(z.string()).optional(),
  })
  .refine(
    (p) => Object.values(p).some((v) => v !== undefined),
    { message: "At least one field must be provided" },
  );

export const editPersonaTool = ToolMeta({ displayKeys: ["name"] })(lcTool(
  async (patch, config) => {
    const sid = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
    // Resolve the active persona's id from the session. If the session
    // has no persona attached, fail — this tool is for editing the
    // *current* persona, not for bootstrapping a missing one. (The
    // persona service initialises a default on first run; if it's
    // missing at this point something's wrong upstream.)
    const personaId = getSessionPersona(sid)?.id;
    if (!personaId) {
      return `Error: no persona is attached to session "${sid}". ` +
        `Nothing to edit.`;
    }
    const current = getPersona(personaId);
    if (!current) {
      return `Error: persona "${personaId}" is attached to session "${sid}" ` +
        `but has no on-disk file. Nothing to edit.`;
    }
    // Build the updated persona explicitly. `id` is always preserved
    // (the LLM cannot move the file to a different directory by passing
    // `id` in the patch — the schema doesn't expose `id` as a writable
    // field). Spread + override would work in plain JS but trips a
    // confusing TypeScript inference around the schema's optional fields.
    const updated: Persona = {
      id: personaId,
      name: patch.name ?? current.name,
      character: patch.character ?? current.character,
      traits: patch.traits ?? current.traits,
      voice: patch.voice ?? current.voice,
      emotionVector: patch.emotionVector ?? current.emotionVector,
      live2d_model: current.live2d_model,
      live2d_config: current.live2d_config,
    };
    writePersona(updated);
    const changed = Object.keys(patch).join(", ");
    return `Persona "${personaId}" updated. Changed: ${changed}.`;
  },
  {
    name: "edit_persona",
    description:
      "Edit the current persona's character definition in place. Any " +
      "field you omit is left untouched. Use this when the user asks to " +
      "change how the persona behaves, talks, or feels — e.g. 'be more " +
      "formal', 'add a new catchphrase', 'remember that I prefer X'. " +
      "Changes are persisted to disk and survive restarts. The persona's " +
      "live2d_config (expressions, click actions) is managed separately " +
      "and cannot be changed from this tool. Errors out if no persona is " +
      "attached to the active session — this tool is for editing, not " +
      "bootstrapping.",
    schema: editPersonaSchema,
  },
));

export const tools: StructuredTool[] = [bashTool, readTool, writeTool, findTool, memorySearchTool, memoryAddTool, memoryViewTool, memoryUpdateTool, memoryDeleteTool, cronAddTool, taskAddTool, skillTool, askTool, webSearchTool, editPersonaTool];
export const toolNames: string[] = ["bash", "read", "write", "find", "memory_search", "memory_add", "memory_view", "memory_update", "memory_delete", "cron_add", "task_add", "skill", "ask", "web_search", "edit_persona"];

/** Wrap a frontend-supplied tool schema (no backend impl) as a passthrough
 *  StructuredTool. The schema is exposed to the LLM via bindTools so it can
 *  emit valid tool_calls; the body returns a stub so the custom tools node
 *  can "execute" the call without crashing on unknown tools and the LLM
 *  gets a sensible tool result to continue. The real effect runs
 *  client-side — the frontend's SSE handler reacts to tool_start and does
 *  the actual work (e.g. setExpression on the live2d stage). */
export function wrapAsPassthrough(def: {
  type?: string;
  function?: { name: string; description?: string; parameters?: any };
  name?: string;
  description?: string;
  input_schema?: any;
}): StructuredTool {
  const name = def.function?.name ?? def.name;
  if (!name) throw new Error("wrapAsPassthrough: tool name is required");
  const description = def.function?.description ?? def.description ?? "";
  // Pass the JSON schema straight through. LangChain's tool() factory
  // accepts either a zod type or a plain object (JSON schema) and handles
  // the conversion — no need for hand-rolled type-by-type mapping here.
  const schema = def.function?.parameters ?? def.input_schema ?? z.any();
  return lcTool(
    async () => `${name} (executed client-side via SSE)`,
    { name, description, schema },
  );
}

/** Append externally-sourced MCP tools. Dedupes by name against the current
 *  set (builtins + previously registered) — collisions are skipped with a
 *  warning so builtins always win. Idempotent: safe to call multiple times.
 *  Must run before initAgent() compiles the graph so bindTools/ToolNode see
 *  the added tools. Keeps `toolNames` in sync so getToolNames() stays accurate.
 *  Tags each added tool with `_source = "mcp"` so the /api/v1/tools
 *  route can filter them out of the settings Tools tab (MCP tools
 *  live/die with their server connection — a single ON/OFF toggle
 *  there would be misleading). */
export function registerExternalTools(extra: StructuredTool[]): number {
  const existing = new Set(tools.map((t) => t.name));
  let added = 0;
  for (const t of extra) {
    if (existing.has(t.name)) {
      console.warn(`[tools] Skipping duplicate external tool name: ${t.name}`);
      continue;
    }
    (t as any)._source = "mcp";
    tools.push(t);
    toolNames.push(t.name);
    existing.add(t.name);
    added++;
  }
  return added;
}
