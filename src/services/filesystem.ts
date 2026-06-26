import fs from "fs";
import { resolve, join, relative } from "path";
import { createHash } from "crypto";
import { createTwoFilesPatch } from "diff";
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
    const all = text.split("\n");
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    logFileOp(sessionId, "read_lines", `${path} L${opts.startLine}-${end}`);
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  // full read
  logFileOp(sessionId, "read", path);
  return text;
}

/** Replace [startLine, startLine + lines) with `content` in an existing file.
 *  No-op on a missing file — caller is expected to validate path. The splice
 *  is raw: trailing newlines in `content` are the caller's responsibility,
 *  matching the spirit of the previous byte-offset mode (no auto-magic). */
function spliceLines(text: string, startLine: number, lines: number, content: string): string {
  // Find the byte offset of line index `i` (start of that line).
  // If `i` is past the last line, returns text.length.
  const lineOffset = (i: number): number => {
    if (i <= 0) return 0;
    let off = 0;
    for (let k = 0; k < i; k++) {
      const nl = text.indexOf("\n", off);
      if (nl === -1) return text.length;
      off = nl + 1;
    }
    return off;
  };
  const start = lineOffset(startLine);
  const end = lineOffset(startLine + lines);
  return text.slice(0, start) + content + text.slice(end);
}

/** Write content, then save a full-content snapshot for version history
 *  (unless opts.noGit). Returns a unified diff of old → new for display.
 *  Three modes: full overwrite (no opts), line-range replace (startLine +
 *  lines; lines=0 = pure insert at startLine). Byte offset and append were
 *  removed — row-based edit is the only local-edit primitive. */
export async function writeFile(path: string, content: string, sessionId: string, opts?: WriteOptions): Promise<string> {
  const rp = resolve(path);
  const dirP = join(rp, "..");
  if (!fs.existsSync(dirP)) fs.mkdirSync(dirP, { recursive: true });

  const oldContent = fs.existsSync(rp) ? fs.readFileSync(rp, "utf-8") : "";
  let finalContent: string;

  if (opts?.startLine !== undefined) {
    if (opts.lines === undefined) {
      throw new Error("writeFile: startLine requires lines (count of lines to replace)");
    }
    if (!fs.existsSync(rp)) {
      throw new Error(`writeFile: cannot line-edit; file does not exist: ${path}`);
    }
    finalContent = spliceLines(oldContent, opts.startLine, opts.lines, content);
    fs.writeFileSync(rp, finalContent, "utf-8");
    logFileOp(sessionId, "write_lines", `${path} L${opts.startLine}+${opts.lines}`);
  } else {
    fs.writeFileSync(rp, content);
    finalContent = content;
    logFileOp(sessionId, "write", path, content.length);
  }

  if (!opts?.noGit) saveSnapshot(sessionId, rp, finalContent);

  const relPath = relative(process.cwd(), rp).replace(/\\/g, "/");
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, oldContent, finalContent);
  return `diff --git a/${relPath} b/${relPath}\n${patch}`;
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
  const relPath = relative(process.cwd(), rp).replace(/\\/g, "/");
  const patch = createTwoFilesPatch(`a/${relPath}`, `b/${relPath}`, c1, c2);
  const out = `diff --git a/${relPath} (${ref1} → ${ref2})\n${patch}`;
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
