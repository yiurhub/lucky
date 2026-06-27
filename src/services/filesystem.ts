import fs from "fs";
import { resolve, join, relative } from "path";
import { createHash } from "crypto";
import { structuredPatch, formatPatch } from "diff";
import fg from "fast-glob";
import { isBinaryFileSync } from "isbinaryfile";
import { getLuckyDir } from "@/config/index.js";
import { logFileOp } from "@/services/operations-logger.js";

// File version history — full-content snapshots, no VCS.
//
// Each write saves a full snapshot of the resulting file content under
// ~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>, where
// <pathHash> is a stable hash of the absolute path (so a path maps to one
// directory regardless of separators) and <n> is a per-path, monotonically
// increasing version number. A ".path" marker in each directory stores the
// original path so history listings can display it. rollback reads a
// snapshot directly; diff compares two snapshots.

// --- read options ---
// Row-based only: full read (no opts) or line range (startLine + lines).
// Byte offsets were removed — the LLM thinks in lines, not bytes.
export interface ReadOptions {
  startLine?: number; // 0-based line index to start at
  lines?: number;     // max lines from startLine
}
export interface ReadLinesResult { lines: string[]; hasMore: boolean; totalLines: number }

// Result of a write: enough info for the tool layer to format a response
// that surfaces the state transition (old/new line count, snapshot) to the
// LLM. Without this, an LLM that reasons about line indices has no
// authoritative way to know whether a write landed where it expected —
// the diff alone is easy to misread, especially when the same line
// appears multiple times in the file.
export interface WriteResult {
  diff: string;
  mode: "overwrite" | "replace";
  oldTotalLines: number;
  newTotalLines: number;
  contentBytes: number;
  snapshotVersion?: number;
  snapshotHash?: string;
}

// --- write options ---
// Row-based only: full overwrite (no opts), line-range replace (startLine +
// lines), or noGit to skip the version snapshot.
export interface WriteOptions {
  startLine?: number; // 0-based line index where replacement begins
  lines?: number;     // number of existing lines to replace (0 = pure insert)
  noGit?: boolean;    // skip the version snapshot
}

// --- internal helpers ---

// Per-session history root: ~/.lucky/file-history/<sessionId>/
function historyDir(sessionId: string): string {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Stable hash (full sha1 hex, 40 chars) for content or paths. Never truncated
// — a truncated hash used as a directory/snapshot name collides and would mix
// up or overwrite unrelated file histories.
function hash(s: string): string {
  return createHash("sha1").update(s, "utf-8").digest("hex");
}

// Directory holding all snapshots of one file path: historyDir/<pathHash>/
function snapshotDir(sessionId: string, absPath: string): string {
  return join(historyDir(sessionId), hash(absPath));
}

// Standard git-format unified diff used by both writeFile() and diff().
// The legacy `Index: …\n===` header from createTwoFilesPatch is rejected
// by strict parsers (parse-diff, diff2html, etc.) consumed by the
// live2d frontend's DiffViewer — `formatPatch(p, {isGit:true})` emits the
// `diff --git …\n--- …\n+++ …\n@@ …` shape every parser expects.
// The diff library is the single source of the hunk math; we just hand
// it the structured patch and let it serialize.
function buildGitDiff(absPath: string, oldContent: string, newContent: string): string {
  const relPath = relative(process.cwd(), absPath).replace(/\\/g, "/");
  const patch = structuredPatch(`a/${relPath}`, `b/${relPath}`, oldContent, newContent);
  (patch as any).isGit = true;
  return formatPatch(patch);
}

const VERSION_RE = /@v(\d+)$/;

// Persist a full-content snapshot for the current write. Creates a new file
// named <contentHash>@v<n>; n is per-path and monotonically increasing.
function saveSnapshot(sessionId: string, absPath: string, content: string): { hash: string; version: number } {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const marker = join(dir, ".path");
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, absPath);
  const version = fs.readdirSync(dir).filter((f) => VERSION_RE.test(f)).length + 1;
  const contentHash = hash(content);
  fs.writeFileSync(join(dir, `${contentHash}@v${version}`), content);
  return { hash: contentHash, version };
}

// Resolve the snapshot file for a path + version label. Accepts "2", "v2",
// or "<hash>@v2".
function snapshotFile(sessionId: string, absPath: string, ref: string): string | null {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) return null;
  const v = String(ref).replace(/^.*@v/, "").replace(/^v/, "");
  const found = fs.readdirSync(dir).find((f) => VERSION_RE.test(f) && f.endsWith(`@v${v}`));
  return found ? join(dir, found) : null;
}

// --- exports ---

export async function initFilesystem(sessionId: string): Promise<void> {
  historyDir(sessionId);
}

/** Read file: full or line-range. */
export function readFile(path: string, sessionId: string, opts?: ReadOptions): string | ReadLinesResult {
  const rp = resolve(path);
  let buf: Buffer;
  try { buf = fs.readFileSync(rp); } catch { return "Not found: " + path; }
  // isbinaryfile: magic bytes + null-byte heuristic, sync. Without this guard
  // a 50MB ZIP would land in the LLM context as UTF-8 replacement chars and
  // blow the context window on the next model call.
  if (isBinaryFileSync(buf, buf.length)) {
    return `Error: ${path} appears to be a binary file (${buf.length} bytes). ` +
      `Use a specialized skill (pdf, xlsx, etc.) for binary content.`;
  }
  const text = buf.toString("utf-8");
  // line mode
  if (opts?.startLine !== undefined) {
    // Split on \n then drop a single trailing empty element so totalLines
    // matches the count of *visible* lines. Files ending with "\n" would
    // otherwise inflate the count by one and mislead callers that use
    // `totalLines` to compute an append-at-end startLine.
    // CRLF files: lines still carry a trailing "\r" — that's fine for
    // indexing because we split on "\n", but the caller may want to strip
    // the "\r" when displaying. We leave stripping to the agent tool
    // (readTool) since the full-read path wants bytes verbatim.
    let all = text.split("\n");
    if (all.length > 0 && all[all.length - 1] === "") all.pop();
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    logFileOp(sessionId, "read_lines", `${path} L${opts.startLine}-${end}`);
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  // full read
  logFileOp(sessionId, "read", path);
  return text;
}

// Byte offset of line index `i` (start of that line). If `i` is past the
// last line, returns text.length. Pure byte math — no awareness of the
// file's line-ending style (CRLF vs LF) is needed here because we split
// on "\n" and skip past the "\n" itself; the "\r" of a CRLF terminator
// stays inside the preceding line.
function lineOffset(text: string, i: number): number {
  if (i <= 0) return 0;
  let off = 0;
  for (let k = 0; k < i; k++) {
    const nl = text.indexOf("\n", off);
    if (nl === -1) return text.length;
    off = nl + 1;
  }
  return off;
}

/** Replace [startLine, startLine + lines) with `content` in an existing file.
 *  No-op on a missing file — caller is expected to validate path.
 *
 *  Line-terminator handling: if `content` does NOT end with a `\n` AND
 *  there is more file content after the splice region, we auto-append
 *  the file's line terminator (`\n` for LF files, `\r\n` for CRLF files)
 *  so the inserted text doesn't glue onto the first character of the
 *  next kept line. Without this, `lines=1 content="B"` on `"a\nb\nc\n"`
 *  produces `"a\nBc\n"` — a real correctness bug that bites LLMs hard.
 *  The caller can opt out of the auto-append by always providing a
 *  trailing newline; we never strip one they did provide. Splice at the
 *  end of the file is left alone so `lines=0` stays a clean append. */
function applyLineEdit(text: string, startLine: number, lines: number, content: string): string {
  const start = lineOffset(text, startLine);
  const end = lineOffset(text, startLine + lines);
  const tail = text.slice(end);
  const term = text.includes("\r\n") ? "\r\n" : "\n";
  const needsSep = !content.endsWith("\n") && tail.length > 0;
  const normalized = needsSep ? content + term : content;
  return text.slice(0, start) + normalized + tail;
}

/** Write content, then save a full-content snapshot for version history
 *  (unless opts.noGit). Returns a unified diff of old → new for display.
 *  Three modes: full overwrite (no opts), line-range replace (startLine +
 *  lines; lines=0 = pure insert at startLine). Byte offset and append were
 *  removed — row-based edit is the only local-edit primitive.
 *
 *  CRLF handling for line-range edits: if the existing file uses CRLF
 *  line endings, we normalize the spliced `finalContent` so every line
 *  ends with `\r\n` (turning any bare `\n` the LLM emitted into CRLF,
 *  leaving existing `\r\n` alone via negative lookbehind). Without this
 *  step, an LF-only `content` spliced into a CRLF file leaves mixed
 *  endings; the resulting diff marks every line as "changed" because the
 *  line terminator differs, which the LLM misreads as a massive edit and
 *  tries to "fix" by rewriting the file (introducing real misalignment).
 *  Full-overwrite mode is left alone — when the LLM creates a file from
 *  scratch it picks its own line endings.
 *
 *  Bounds checking (line-range mode only): if `lines > 0` and the
 *  requested range [startLine, startLine+lines) extends past the end of
 *  the file, we throw a descriptive Error instead of silently truncating
 *  the replacement. This catches the common LLM mistake of using
 *  stale/guessed line counts that no longer match the file (after prior
 *  edits grew the file, or after the LLM simply miscounted). Without
 *  this check, the splice still runs but produces an output the LLM did
 *  not intend — usually with content shifted to the wrong line. Pure
 *  inserts (`lines === 0`) are exempt; `startLine > totalLines` collapses
 *  to end-of-file via lineOffset(). */
export async function writeFile(path: string, content: string, sessionId: string, opts?: WriteOptions): Promise<WriteResult> {
  const rp = resolve(path);
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });

  const oldContent = fs.existsSync(rp) ? fs.readFileSync(rp, "utf-8") : "";
  const oldTotalLines = oldContent.length === 0 ? 0 : oldContent.split("\n").length - (oldContent.endsWith("\n") ? 1 : 0);
  let finalContent: string;
  let mode: "overwrite" | "replace";

  if (opts?.startLine !== undefined) {
    if (opts.lines === undefined) {
      throw new Error("writeFile: startLine requires lines (count of lines to replace)");
    }
    if (!fs.existsSync(rp)) {
      throw new Error(`writeFile: cannot line-edit; file does not exist: ${path}`);
    }
    // Bounds check (only for non-pure-insert replaces). Catches the LLM
    // miscount / stale-line-number class of bugs before they corrupt the
    // file. We measure against `oldTotalLines` (visible-line count) — if
    // startLine + lines goes beyond that, the splice would silently drop
    // or shift content.
    if (opts.lines > 0 && opts.startLine + opts.lines > oldTotalLines) {
      throw new Error(
        `writeFile: line range out of bounds for ${path}: ` +
        `startLine=${opts.startLine} + lines=${opts.lines} = ${opts.startLine + opts.lines}, ` +
        `but file has only ${oldTotalLines} line(s). ` +
        `Re-read the file to refresh line indices before retrying.`,
      );
    }
    finalContent = applyLineEdit(oldContent, opts.startLine, opts.lines, content);
    if (oldContent.includes("\r\n")) {
      finalContent = finalContent.replace(/(?<!\r)\n/g, "\r\n");
    }
    fs.writeFileSync(rp, finalContent, "utf-8");
    logFileOp(sessionId, "write_lines", `${path} L${opts.startLine}+${opts.lines}`);
    mode = "replace";
  } else {
    fs.writeFileSync(rp, content);
    finalContent = content;
    logFileOp(sessionId, "write", path, content.length);
    mode = "overwrite";
  }

  const newTotalLines = finalContent.length === 0 ? 0 : finalContent.split("\n").length - (finalContent.endsWith("\n") ? 1 : 0);
  const snapshot = opts?.noGit ? undefined : saveSnapshot(sessionId, rp, finalContent);

  return {
    diff: buildGitDiff(rp, oldContent, finalContent),
    mode,
    oldTotalLines,
    newTotalLines,
    contentBytes: Buffer.byteLength(finalContent, "utf-8"),
    snapshotVersion: snapshot?.version,
    snapshotHash: snapshot?.hash,
  };
}

export function exists(path: string): boolean { return fs.existsSync(resolve(path)); }

export function getFileSize(path: string): number {
  try { return fs.statSync(resolve(path)).size; } catch { return -1; }
}

/** Walk `dirPath` and return all file paths. Replaces the old recursive
 *  readdirSync walk. fast-glob gives us concurrent traversal and glob
 *  handling. We skip node_modules + .git (industry-standard — every
 *  build tool does this); honoring a project's full .gitignore would
 *  need a parser, which is more machinery than this listFiles is worth. */
const BUILTIN_IGNORES = ["**/node_modules/**", "**/.git/**"];

export async function listFiles(dirPath: string): Promise<string[]> {
  return fg("**/*", {
    cwd: resolve(dirPath),
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: BUILTIN_IGNORES,
  });
}

export async function findFiles(keyword: string): Promise<string[]> {
  return (await listFiles(".")).filter(f => f.toLowerCase().includes(keyword.toLowerCase()));
}

/** List every saved snapshot version across all files in a session. */
export async function fileHistory(sessionId: string): Promise<Array<{ path: string; hash: string; version: string; timestamp: number }>> {
  const root = historyDir(sessionId);
  if (!fs.existsSync(root)) return [];
  const out: Array<{ path: string; hash: string; version: string; timestamp: number }> = [];
  for (const sub of fs.readdirSync(root, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const dir = join(root, sub.name);
    const marker = join(dir, ".path");
    const pathStr = fs.existsSync(marker) ? fs.readFileSync(marker, "utf-8") : sub.name;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(VERSION_RE);
      if (!m || m.index === undefined) continue;
      let ts = 0;
      try { ts = fs.statSync(join(dir, f)).mtimeMs; } catch {}
      out.push({ path: pathStr, hash: f.slice(0, m.index), version: m[1], timestamp: ts });
    }
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  for (const r of out) console.log(`  v${r.version}  ${r.hash}  ${new Date(r.timestamp).toLocaleString()}  ${r.path}`);
  return out;
}

/** Show the unified diff between two versions of a file. */
export async function diff(path: string, ref1: string, ref2: string, sessionId: string): Promise<string> {
  const rp = resolve(path);
  const f1 = snapshotFile(sessionId, rp, ref1);
  const f2 = snapshotFile(sessionId, rp, ref2);
  if (!f1 || !f2) { console.log(`Version not found: ${!f1 ? ref1 : ref2}`); return ""; }
  const c1 = fs.readFileSync(f1, "utf-8");
  const c2 = fs.readFileSync(f2, "utf-8");
  const out = buildGitDiff(rp, c1, c2);
  console.log(out);
  return out;
}

/** Restore a file to a previously saved version. */
export async function rollback(path: string, ref: string, sessionId: string): Promise<boolean> {
  const rp = resolve(path);
  const f = snapshotFile(sessionId, rp, ref);
  if (!f) { console.log(`Version ${ref} not found for ${path}`); return false; }
  const content = fs.readFileSync(f, "utf-8");
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });
  fs.writeFileSync(rp, content);
  logFileOp(sessionId, "rollback", `${path} → ${ref}`);
  console.log(`Rolled back ${path} to ${ref}`);
  return true;
}
