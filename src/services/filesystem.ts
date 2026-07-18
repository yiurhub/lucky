import { mkdir, readFile as nodeReadFile, writeFile as nodeWriteFile, readdir, stat, rm, unlink } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { structuredPatch, formatPatch } from "diff";
import fg from "fast-glob";
import { isBinaryFile } from "isbinaryfile";
import { getLuckyDir } from "@/config/index.js";
import { logFileOp } from "@/services/operations-logger.js";

/** Full-content file snapshots under `~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>`.
 *  Not a VCS — each write saves a complete copy; rollback reads a snapshot, diff compares two. */
export interface ReadOptions {
  startLine?: number;
  lines?: number;
  /** CC `FileReadingLimits` parity: callers in the post-compact fast-resume
   *  path pass the 5K cap explicitly so the read tool's normal 25K-token
   *  cap doesn't override the per-file restore budget. `tokens` falls
   *  through to the configured default when omitted. */
  tokens?: number;
}

/** CC `src/utils/file.ts:48` `MAX_OUTPUT_SIZE` verbatim. 256 KB total file
 *  size, checked pre-read against the on-disk byte length. Anything
 *  larger throws an error so the LLM gets a ~100-byte error tool-result
 *  (CC comment in limits.ts:9-14 — the throw path yields lower tool-
 *  result tokens than truncating at the cap, and the model recovers via
 *  offset/limit parameters). */
export const MAX_OUTPUT_SIZE = 0.25 * 1024 * 1024;

/** CC `FileReadTool/limits.ts:18` `DEFAULT_MAX_OUTPUT_TOKENS` verbatim.
 *  Post-read token cap, applied after the file is fully read and decoded
 *  as UTF-8. Overridable via the `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS`
 *  env var (CC parity, namespaced as `LUCKY_*` so the same env doesn't
 *  collide with a sibling CC install). */
export const DEFAULT_MAX_OUTPUT_TOKENS = 25_000;

/** Env var override. Mirrors CC's `getEnvMaxTokens` (limits.ts:24-33):
 *  parse a positive integer; fall through to the next precedence tier
 *  (default) on NaN / non-positive / unset. */
function getEnvMaxTokens(): number | undefined {
  const override = process.env.LUCKY_FILE_READ_MAX_OUTPUT_TOKENS ?? process.env.CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS;
  if (override) {
    const parsed = parseInt(override, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

/** Resolve the effective maxTokens for a `readFile` call. `opts.tokens`
 *  (per-call, used by the post-compact restore path with POST_COMPACT_MAX_TOKENS_PER_FILE)
 *  beats env var beats default — same precedence as CC's `getDefaultFileReadingLimits`. */
export function resolveMaxTokens(optsTokens?: number): number {
  return optsTokens ?? getEnvMaxTokens() ?? DEFAULT_MAX_OUTPUT_TOKENS;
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

async function historyDir(sessionId: string): Promise<string> {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  await mkdir(dir, { recursive: true });
  return dir;
}

// Full 40-char sha1 hex — truncated hashes as directory/snapshot names collide and merge unrelated histories.
function hash(s: string): string {
  return createHash("sha1").update(s, "utf-8").digest("hex");
}

async function snapshotDir(sessionId: string, absPath: string): Promise<string> {
  return join(await historyDir(sessionId), hash(absPath));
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

async function saveSnapshot(sessionId: string, absPath: string, content: string): Promise<{ hash: string; version: number }> {
  const dir = await snapshotDir(sessionId, absPath);
  await mkdir(dir, { recursive: true });
  const marker = join(dir, ".path");
  if (!(await pathExists(marker))) await nodeWriteFile(marker, absPath);
  // Version = highest existing + 1, NOT file-count + 1: pruning drops old
  // `@v<n>`, and a count-based scheme would then reuse a number and overwrite a
  // newer snapshot. Monotonic numbering survives pruning.
  const entries = await readdir(dir);
  const maxV = entries.reduce((mx, f) => {
    const m = f.match(VERSION_RE);
    return m ? Math.max(mx, parseInt(m[1], 10)) : mx;
  }, 0);
  const version = maxV + 1;
  const contentHash = hash(content);
  await nodeWriteFile(join(dir, `${contentHash}@v${version}`), content);
  await pruneOldestSnapshots(dir, MAX_VERSIONS_PER_FILE);
  return { hash: contentHash, version };
}

/** Delete the lowest-versioned snapshots until at most `keep` remain. Version
 *  numbers are monotonic, so this never renumbers later copies. */
async function pruneOldestSnapshots(dir: string, keep: number): Promise<void> {
  const entries = (await readdir(dir))
    .map((f) => {
      const m = f.match(VERSION_RE);
      return m ? { file: f, version: parseInt(m[1], 10) } : null;
    })
    .filter((v): v is { file: string; version: number } => v !== null);
  if (entries.length <= keep) return;
  entries.sort((a, b) => a.version - b.version);
  for (const { file } of entries.slice(0, entries.length - keep)) {
    try { await unlink(join(dir, file)); } catch {}
  }
}

async function snapshotFile(sessionId: string, absPath: string, ref: string): Promise<string | null> {
  const dir = await snapshotDir(sessionId, absPath);
  if (!(await pathExists(dir))) return null;
  const v = String(ref).replace(/^.*@v/, "").replace(/^v/, "");
  const entries = await readdir(dir);
  const found = entries.find((f) => VERSION_RE.test(f) && f.endsWith(`@v${v}`));
  return found ? join(dir, found) : null;
}

async function pathExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

export async function initFilesystem(sessionId: string): Promise<void> {
  await historyDir(sessionId);
}

/** Remove the entire file-history tree for a session — per-file snapshot dirs
 *  plus the session-owned blob store beneath `__blobs__`. Called on session
 *  deletion so neither orphans. No-op when the session never wrote anything. */
export async function removeSessionFileHistory(sessionId: string): Promise<void> {
  const dir = join(getLuckyDir(), "file-history", sessionId);
  try { await rm(dir, { recursive: true, force: true }); } catch {}
}

/** Read file: full text or line range. CC `FileReadTool` parity —
 *  two-tier limit (256 KB pre-read, 25K-token post-read) with env var
 *  override; binary files rejected with a size message. */
export async function readFile(path: string, sessionId: string, opts?: ReadOptions): Promise<string | ReadLinesResult> {
  const rp = resolve(path);
  let stat: import("node:fs").Stats;
  try { stat = await (await import("node:fs/promises")).stat(rp); } catch { return "Not found: " + path; }
  // CC `MAX_OUTPUT_SIZE` 256 KB pre-read check (limits.ts:5-7). Throws
  // rather than truncates — the LLM gets a tiny error tool-result and
  // retries with offset/limit (CC limits.ts:9-14 rationale).
  if (stat.size > MAX_OUTPUT_SIZE) {
    const err =
      `Error: ${path} is too large (${stat.size} bytes > ${MAX_OUTPUT_SIZE} byte cap). ` +
      `Use offset and limit parameters to read specific portions, or search for specific content instead.`;
    logFileOp(sessionId, "read_oversize", `${path} ${stat.size}B`);
    return err;
  }
  let buf: Buffer;
  try { buf = await nodeReadFile(rp); } catch { return "Not found: " + path; }
  // Without this guard a 50MB ZIP would land in the LLM context as UTF-8 replacement chars.
  if (await isBinaryFile(buf, buf.length)) {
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
  // CC `validateContentTokens` (FileReadTool.ts:178) post-read token cap.
  // 4 chars ≈ 1 token (BPE average) is CC's rough estimate; Lucky's
  // countTokens() in src/utils/token-utils.ts is the same BPE path the
  // LLM uses, so we lean on it for accuracy over the 4-chars shortcut.
  const maxTokens = resolveMaxTokens(opts?.tokens);
  const tokCount = await import("@/utils/token-utils.js").then((m) => m.countTokens(text));
  if (tokCount > maxTokens) {
    const err =
      `Error: File content (${tokCount} tokens) exceeds maximum allowed tokens (${maxTokens}). ` +
      `Use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`;
    logFileOp(sessionId, "read_overtokens", `${path} ${tokCount}t`);
    return err;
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
  await mkdir(dirP, { recursive: true });

  const fileExists = await pathExists(rp);
  const oldContent = fileExists ? await nodeReadFile(rp, "utf-8") : "";
  const oldTotalLines = oldContent.length === 0 ? 0 : oldContent.split("\n").length - (oldContent.endsWith("\n") ? 1 : 0);
  let finalContent: string;
  let mode: "overwrite" | "replace";

  if (opts?.startLine !== undefined) {
    if (opts.lines === undefined) {
      throw new Error("writeFile: startLine requires lines (count of lines to replace)");
    }
    if (!fileExists) {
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
    await nodeWriteFile(rp, finalContent, "utf-8");
    logFileOp(sessionId, "write_lines", `${path} L${opts.startLine}+${opts.lines}`);
    mode = "replace";
  } else {
    await nodeWriteFile(rp, content);
    finalContent = content;
    logFileOp(sessionId, "write", path, content.length);
    mode = "overwrite";
  }

  const newTotalLines = finalContent.length === 0 ? 0 : finalContent.split("\n").length - (finalContent.endsWith("\n") ? 1 : 0);
  const snapshot = opts?.noGit ? undefined : await saveSnapshot(sessionId, rp, finalContent);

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

export async function exists(path: string): Promise<boolean> {
  return pathExists(resolve(path));
}

export async function getFileSize(path: string): Promise<number> {
  try { return (await stat(resolve(path))).size; } catch { return -1; }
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
  const root = await historyDir(sessionId);
  if (!(await pathExists(root))) return [];
  const out: Array<{ path: string; hash: string; version: string; timestamp: number }> = [];
  for (const sub of await readdir(root, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    const dir = join(root, sub.name);
    const marker = join(dir, ".path");
    const pathStr = (await pathExists(marker)) ? await nodeReadFile(marker, "utf-8") : sub.name;
    for (const f of await readdir(dir)) {
      const m = f.match(VERSION_RE);
      if (!m || m.index === undefined) continue;
      let ts = 0;
      try { ts = (await stat(join(dir, f))).mtimeMs; } catch {}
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
  const f1 = await snapshotFile(sessionId, rp, ref1);
  const f2 = await snapshotFile(sessionId, rp, ref2);
  if (!f1 || !f2) { console.log(`Version not found: ${!f1 ? ref1 : ref2}`); return ""; }
  const c1 = await nodeReadFile(f1, "utf-8");
  const c2 = await nodeReadFile(f2, "utf-8");
  const out = buildGitDiff(rp, c1, c2);
  console.log(out);
  return out;
}

/** Restore a file to a previously saved version. */
export async function rollback(path: string, ref: string, sessionId: string): Promise<boolean> {
  const rp = resolve(path);
  const f = await snapshotFile(sessionId, rp, ref);
  if (!f) { console.log(`Version ${ref} not found for ${path}`); return false; }
  const content = await nodeReadFile(f, "utf-8");
  const dirP = join(rp, "..");
  await mkdir(dirP, { recursive: true });
  await nodeWriteFile(rp, content);
  logFileOp(sessionId, "rollback", `${path} → ${ref}`);
  console.log(`Rolled back ${path} to ${ref}`);
  return true;
}
