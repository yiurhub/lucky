/** Size / token limits for the read tool. CC parity verbatim, namespaced as
 *  LUCKY_* so a sibling CC install on the same machine doesn't see a
 *  colliding env var. */
import type { SeamOpts } from '@/dsh/fs.js';

export interface ReadOptions extends SeamOpts {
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

export interface ReadLinesResult {
  lines: string[];
  hasMore: boolean;
  totalLines: number;
}

export interface WriteResult {
  diff: string;
  mode: 'overwrite' | 'replace';
  oldTotalLines: number;
  newTotalLines: number;
  contentBytes: number;
}

export interface WriteOptions extends SeamOpts {
  startLine?: number;
  lines?: number;
  noGit?: boolean;
}
