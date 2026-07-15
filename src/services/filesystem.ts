import fs from "fs";
import { resolve, join, relative } from "path";
import { createHash } from "crypto";
import { structuredPatch, formatPatch } from "diff";
import fg from "fast-glob";
import { isBinaryFileSync } from "isbinaryfile";
import { getLuckyDir } from "@/config/index.js";
import { logFileOp } from "@/services/operations-logger.js";

/** Full-content file snapshots under `~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>`.
 *  Not a VCS — each write saves a complete copy; rollback reads a snapshot, diff compares two. */
export interface ReadOptions {
  startLine?: number;
  lines?: number;
}

export interface ReadLinesResult { lines: string[]; hasMore: boolean; totalLines: number }

export interface WriteResult {
  diff: string;
  mode: "overwrite" | "replace";
  oldTotalLines: number;
  newTotalLines: number;
  contentBytes: number;
  snapshotVersion?: number;
  snapshotHash?: string;
}

export interface WriteOptions {
  startLine?: number;
  lines?: number;
  noGit?: boolean;
}

function historyDir(sessionId: string): string {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Full 40-char sha1 hex — truncated hashes as directory/snapshot names collide and merge unrelated histories.
function hash(s: string): string {
  return createHash("sha1").update(s, "utf-8").digest("hex");
}

function snapshotDir(sessionId: string, absPath: string): string {
  return join(historyDir(sessionId), hash(absPath));
}

function buildGitDiff(absPath: string, oldContent: string, newContent: string): string {
  const relPath = relative(process.cwd(), absPath).replace(/\\/g, "/");
  const patch = structuredPatch(`a/${relPath}`, `b/${relPath}`, oldContent, newContent);
  (patch as any).isGit = true;
  return formatPatch(patch);
}

const VERSION_RE = /@v(\d+)$/;

/** Per-file FIFO cap on full-content snapshots. lucky's history is per-file
 *  (each write stores one @v<n>), unlike Claude Code's per-turn snapshot model,
 *  so a per-file bound is what keeps a hot file's versions from growing without
 *  limit. Compaction-independent: rollback always retains a recent window. */
const MAX_VERSIONS_PER_FILE = 100;

function saveSnapshot(sessionId: string, absPath: string, content: string): { hash: string; version: number } {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const marker = join(dir, ".path");
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, absPath);
  // Version = highest existing + 1, NOT file-count + 1: pruning drops old
  // `@v<n>`, and a count-based scheme would then reuse a number and overwrite a
  // newer snapshot. Monotonic numbering survives pruning.
  const maxV = fs.readdirSync(dir).reduce((mx, f) => {
    const m = f.match(VERSION_RE);
    return m ? Math.max(mx, parseInt(m[1], 10)) : mx;
  }, 0);
  const version = maxV + 1;
  const contentHash = hash(content);
  fs.writeFileSync(join(dir, `${contentHash}@v${version}`), content);
  pruneOldestSnapshots(dir, MAX_VERSIONS_PER_FILE);
  return { hash: contentHash, version };
}

/** Delete the lowest-versioned snapshots until at most `keep` remain. Version
 *  numbers are monotonic, so this never renumbers later copies. */
function pruneOldestSnapshots(dir: string, keep: number): void {
  const entries = fs.readdirSync(dir)
    .map((f) => {
      const m = f.match(VERSION_RE);
      return m ? { file: f, version: parseInt(m[1], 10) } : null;
    })
    .filter((v): v is { file: string; version: number } => v !== null);
  if (entries.length <= keep) return;
  entries.sort((a, b) => a.version - b.version);
  for (const { file } of entries.slice(0, entries.length - keep)) {
    try { fs.unlinkSync(join(dir, file)); } catch {}
  }
}

function snapshotFile(sessionId: string, absPath: string, ref: string): string | null {
  const dir = snapshotDir(sessionId, absPath);
  if (!fs.existsSync(dir)) return null;
  const v = String(ref).replace(/^.*@v/, "").replace(/^v/, "");
  const found = fs.readdirSync(dir).find((f) => VERSION_RE.test(f) && f.endsWith(`@v${v}`));
  return found ? join(dir, found) : null;
}

export async function initFilesystem(sessionId: string): Promise<void> {
  historyDir(sessionId);
}

/** Remove the entire file-history tree for a session — per-file snapshot dirs
 *  plus the session-owned blob store beneath `__blobs__`. Called on session
 *  deletion so neither orphans. No-op when the session never wrote anything. */
export async function removeSessionFileHistory(sessionId: string): Promise<void> {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  try { await fs.promises.rm(dir, { recursive: true, force: true }); } catch {}
}

/** Read file: full text or line range. Binary files are rejected with a size message. */
export function readFile(path: string, sessionId: string, opts?: ReadOptions): string | ReadLinesResult {
  const rp = resolve(path);
  let buf: Buffer;
  try { buf = fs.readFileSync(rp); } catch { return "Not found: " + path; }
  // Without this guard a 50MB ZIP would land in the LLM context as UTF-8 replacement chars.
  if (isBinaryFileSync(buf, buf.length)) {
    return `Error: ${path} appears to be a binary file (${buf.length} bytes). ` +
      `Use a specialized skill (pdf, xlsx, etc.) for binary content.`;
  }
  const text = buf.toString("utf-8");
  if (opts?.startLine !== undefined) {
    // Drop a single trailing empty element so totalLines matches *visible* line count for files ending in "\n".
    let all = text.split("\n");
    if (all.length > 0 && all[all.length - 1] === "") all.pop();
    const end = opts.lines ? opts.startLine + opts.lines : all.length;
    logFileOp(sessionId, "read_lines", `${path} L${opts.startLine}-${end}`);
    return { lines: all.slice(opts.startLine, end), hasMore: end < all.length, totalLines: all.length };
  }
  logFileOp(sessionId, "read", path);
  return text;
}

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

/** Replace [startLine, startLine + lines) with `content`. Auto-appends the file's line terminator
 *  when `content` lacks a trailing newline and more file content follows, so the insert doesn't
 *  glue onto the next kept line. Splice at EOF is left alone so `lines=0` stays a clean append. */
function applyLineEdit(text: string, startLine: number, lines: number, content: string): string {
  const start = lineOffset(text, startLine);
  const end = lineOffset(text, startLine + lines);
  const tail = text.slice(end);
  const term = text.includes("\r\n") ? "\r\n" : "\n";
  const needsSep = !content.endsWith("\n") && tail.length > 0;
  const normalized = needsSep ? content + term : content;
  return text.slice(0, start) + normalized + tail;
}

/** Write content and snapshot (unless opts.noGit). Returns a unified diff for display.
 *  Modes: full overwrite, line-range replace (lines=0 = pure insert). For CRLF files the
 *  spliced content is normalized so every line ends with `\r\n` — otherwise a mixed-ending
 *  file makes the diff look like every line changed. Bounds-checked in line-range mode. */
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
    // Catches stale/guessed line counts from prior edits; pure inserts (lines=0) skip this check.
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

// Industry-standard skips; honoring a full .gitignore would need a parser — more machinery than this is worth.
const BUILTIN_IGNORES = ["**/node_modules/**", "**/.git/**"];

/** Walk `dirPath` and return all file paths. Skips node_modules + .git. */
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