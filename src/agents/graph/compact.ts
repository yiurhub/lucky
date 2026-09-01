/** Adaptive context compression — Hermes `ContextCompressor.compress` port.
 *  Replaces the old dumb 50/50 message-count split with the full pipeline:
 *  cheap pre-pass (stub/dedupe/truncate/strip-media) → protect head (decaying)
 *  → token-budgeted tail cut → summarise middle → assemble + sanitize. The
 *  orchestration (lock, cooldown, fallback, fast-resume) lives in
 *  `query/compact.ts:runCompaction`; this module is the pure algorithm.
 *
 *  Messages are LangChain `BaseMessage` instances (human/ai/tool/system).
 *  Hermes speaks OpenAI-style role dicts; the role mapping is human=user,
 *  ai=assistant. Every clone goes through `cloneWith` so the persisted
 *  checkpoint is never mutated in place. */
import type { BaseMessage } from '@langchain/core/messages';
import { HumanMessage, RemoveMessage } from '@langchain/core/messages';
import {
  MIN_SUMMARY_TOKENS,
  SUMMARY_RATIO,
  CHARS_PER_TOKEN,
  MAX_TAIL_MESSAGE_FLOOR,
  PROTECT_FIRST_N,
  PROTECT_LAST_N,
  SUMMARY_TARGET_RATIO,
  CONTENT_MAX,
  CONTENT_HEAD,
  CONTENT_TAIL,
  TOOL_ARGS_MAX,
  TOOL_ARGS_HEAD,
  TOOL_ARGS_TRUNCATE_THRESHOLD,
  TOOL_RESULT_STUB_THRESHOLD,
  SUMMARY_END_MARKER,
  FALLBACK_SUMMARY_MAX_CHARS,
  FALLBACK_TURN_MAX_CHARS,
  AUTO_FOCUS_TURN_MAX_CHARS,
} from '../core/compression-constants.js';
import { sanitizeToolMessages, stripCompactionMarkers } from './sanitize.js';
import { estimateTokens } from './cache.js';
import { getMsgType } from './types.js';
import { isMediaBlock } from '@/services/session/blobs.js';

/** Fraction of the context window older messages must consume before
 *  automatic compaction kicks in. Re-exported via the graph barrel. */
export const SUMMARY_INPUT_FRACTION = 0.1;

// ── role helpers ──────────────────────────────────────────────────────
function roleOf(m: any): string {
  const t = getMsgType(m);
  if (t === 'human') return 'user';
  if (t === 'ai') return 'assistant';
  return t ?? 'system';
}
function isImagePart(p: any): boolean {
  if (!p || typeof p !== 'object') return false;
  return p.type === 'image' || p.type === 'image_url' || p.type === 'input_image' || isMediaBlock(p);
}
function contentHasImages(c: any): boolean {
  return Array.isArray(c) && c.some(isImagePart);
}

/** Shallow clone of a BaseMessage with a patched field, preserving the class
 *  (so `_getType()` / `tool_calls` getter survive on the wire). Same pattern
 *  `cache.ts` / `trim.ts` use. */
function cloneWith(m: BaseMessage, patch: Record<string, any>): BaseMessage {
  const Ctor = (m as any).constructor ?? HumanMessage;
  return new Ctor({ ...(m as any), ...patch }) as BaseMessage;
}

/** Best-effort text view of message content (for contains-checks / display). */
function contentText(c: any): string {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    const parts: string[] = [];
    for (const b of c) {
      if (typeof b === 'string') parts.push(b);
      else if (b && typeof b === 'object' && typeof b.text === 'string') parts.push(b.text);
    }
    return parts.join('\n');
  }
  return String(c);
}

/** Token budget for one message (content + tool calls). Uses the same BPE
 *  estimator the rest of the loop uses. */
function msgTokens(m: BaseMessage): number {
  return estimateTokens([m]);
}
function listTokens(msgs: BaseMessage[]): number {
  return estimateTokens(msgs);
}

/** Tool calls on an assistant message, normalized to `{id,name,argsStr}` from
 *  either LangChain v1 `tool_calls` or the OpenAI `additional_kwargs` shape. */
function extractToolCalls(m: any): Array<{ id: string; name: string; argsStr: string }> {
  const out: Array<{ id: string; name: string; argsStr: string }> = [];
  for (const tc of m.tool_calls ?? []) {
    out.push({
      id: tc?.id ?? '',
      name: tc?.name ?? 'unknown',
      argsStr: tc?.args !== undefined ? JSON.stringify(tc.args) : '',
    });
  }
  for (const tc of m.additional_kwargs?.tool_calls ?? []) {
    const fn = tc?.function ?? {};
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    out.push({ id: tc?.id ?? '', name: fn.name ?? 'unknown', argsStr: args });
  }
  return out;
}

/** Recursively shrink long string leaves inside a parsed JSON value, keeping
 *  the structure valid JSON (Hermes `_truncate_tool_call_args_json._shrink`). */
function shrinkLongStrings(obj: any, headChars: number): any {
  if (typeof obj === 'string') return obj.length > headChars ? `${obj.slice(0, headChars)  }...[truncated]` : obj;
  if (Array.isArray(obj)) return obj.map((v) => shrinkLongStrings(v, headChars));
  if (obj && typeof obj === 'object') {
    const o: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) o[k] = shrinkLongStrings(v, headChars);
    return o;
  }
  return obj;
}

/** One-line informative stub for a tool call + its result (Hermes
 *  `_summarize_tool_result`). Lucky tool vocabulary; falls back to a generic
 *  `name(args) → N chars` line for unknown tools. */
function summarizeToolStub(toolName: string, argsStr: string, content: string): string {
  let args: any = {};
  try {
    args = argsStr ? JSON.parse(argsStr) : {};
  } catch {
    /* non-JSON args — best-effort below */
  }
  const text = content || '';
  const chars = text.length;
  const lines = text.trim() ? text.split('\n').length : 0;
  const a = (k: string, dflt = '?') => (args && typeof args === 'object' && args[k] != null ? String(args[k]) : dflt);
  switch (toolName) {
    case 'bash':
    case 'terminal': {
      const cmd = a('command', '');
      const ec = text.match(/"exit_code"\s*:\s*(-?\d+)|exit code\s*(\d+)/i);
      return `[${toolName}] ran \`${cmd.slice(0, 80)}\` -> exit ${ec ? (ec[1] ?? ec[2]) : '?'}, ${lines} lines`;
    }
    case 'read':
    case 'read_file':
      return `[${toolName}] read ${a('file_path', a('path'))} (${chars.toLocaleString()} chars)`;
    case 'write':
    case 'write_file':
      return `[${toolName}] wrote ${a('file_path', a('path'))} (${lines} lines)`;
    case 'edit':
    case 'patch':
      return `[${toolName}] ${a('mode', 'edit')} in ${a('file_path', a('path'))} (${chars.toLocaleString()} chars)`;
    case 'grep':
    case 'search_files':
      return `[${toolName}] search '${a('pattern')}' in ${a('path', '.')} -> ${text.match(/(\d+)\s*(match|result)/i)?.[1] ?? '?'} hits (${chars.toLocaleString()} chars)`;
    case 'glob':
      return `[glob] pattern '${a('pattern')}' -> ${lines} entries`;
    case 'web_search':
    case 'web_fetch':
      return `[${toolName}] ${a('query', a('url'))} (${chars.toLocaleString()} chars)`;
    case 'task_create':
    case 'delegate_task':
    case 'subagent':
      return `[${toolName}] '${a('goal', a('subject')).slice(0, 60)}' (${chars.toLocaleString()} chars)`;
    case 'memory':
      return `[memory] ${a('action')} on ${a('target')}`;
    case 'skill':
      return `[skill] ${a('name', a('action'))} (${chars.toLocaleString()} chars)`;
    case 'ask':
      return '[ask] asked user a question';
    default: {
      const preview = argsStr ? `(${argsStr.slice(0, 60)})` : '';
      return `[${toolName}]${preview} -> ${chars.toLocaleString()} chars`;
    }
  }
}

// ── Phase 1: cheap pre-pass (no LLM call) ─────────────────────────────

/** Replace old tool-result content with 1-line stubs, dedupe identical
 *  results, truncate oversized tool-call args, and strip old image parts —
 *  all OUTSIDE the protected tail. Hermes `_prune_old_tool_results`. */
function pruneOldToolResults(
  messages: BaseMessage[],
  protectTailCount: number,
  protectTailTokens: number
): { messages: BaseMessage[]; pruned: number } {
  if (!messages.length) return { messages, pruned: 0 };
  const result: BaseMessage[] = messages.slice();
  let pruned = 0;

  // tool_call_id -> { name, argsStr } for resolving result rows to their call.
  const callIdToTool = new Map<string, { name: string; argsStr: string }>();
  for (const m of result) {
    if (roleOf(m) !== 'assistant') continue;
    for (const tc of extractToolCalls(m)) if (tc.id) callIdToTool.set(tc.id, { name: tc.name, argsStr: tc.argsStr });
  }

  // Token-budget backward walk → prune boundary (count floor applies in count-space).
  let boundary = result.length;
  const minProtect = Math.min(protectTailCount, result.length);
  let accumulated = 0;
  for (let i = result.length - 1; i >= 0; i--) {
    const tok = msgTokens(result[i]);
    if (accumulated + tok > protectTailTokens && result.length - i >= minProtect) {
      boundary = i;
      break;
    }
    accumulated += tok;
    boundary = i;
  }
  const budgetProtectCount = result.length - boundary;
  const pruneBoundary = result.length - Math.max(budgetProtectCount, minProtect);

  // Pass 1: dedupe identical string tool results (keep newest full copy).
  const contentHashes = new Map<string, string>();
  for (let i = result.length - 1; i >= 0; i--) {
    const m: any = result[i];
    if (roleOf(m) !== 'tool') continue;
    const content = m.content;
    if (typeof content !== 'string' || content.length < TOOL_RESULT_STUB_THRESHOLD) continue;
    const h = simpleStableHash(content);
    if (contentHashes.has(h)) {
      result[i] = cloneWith(m, { content: '[Duplicate tool output — same content as a more recent call]' });
      pruned++;
    } else contentHashes.set(h, String(m.tool_call_id ?? i));
  }

  // Pass 2: stub old tool results + strip old image parts, before the boundary.
  for (let i = 0; i < pruneBoundary; i++) {
    const m: any = result[i];
    if (roleOf(m) !== 'tool') continue;
    const content = m.content;
    if (Array.isArray(content)) {
      if (content.some(isImagePart)) {
        const stripped = content.map((b: any) =>
          isImagePart(b) ? { type: 'text', text: '[screenshot removed to save context]' } : b
        );
        result[i] = cloneWith(m, { content: stripped });
        pruned++;
      }
      continue;
    }
    if (typeof content !== 'string' || !content || content.startsWith('[Duplicate tool output')) continue;
    if (content.length > TOOL_RESULT_STUB_THRESHOLD) {
      const tc = callIdToTool.get(String(m.tool_call_id ?? '')) ?? { name: 'unknown', argsStr: '' };
      result[i] = cloneWith(m, { content: summarizeToolStub(tc.name, tc.argsStr, content) });
      pruned++;
    }
  }

  // Pass 3: truncate oversized tool-call args in assistant messages before the boundary.
  for (let i = 0; i < pruneBoundary; i++) {
    const m: any = result[i];
    if (roleOf(m) !== 'assistant') continue;
    const tcs = m.tool_calls;
    if (!Array.isArray(tcs) || !tcs.length) continue;
    let modified = false;
    const newTcs = tcs.map((tc: any) => {
      const argsStr = tc?.args !== undefined ? JSON.stringify(tc.args) : '';
      if (argsStr.length > TOOL_ARGS_TRUNCATE_THRESHOLD) {
        modified = true;
        return { ...tc, args: shrinkLongStrings(tc.args, TOOL_ARGS_HEAD) };
      }
      return tc;
    });
    if (modified) result[i] = cloneWith(m, { tool_calls: newTcs });
  }

  return { messages: result, pruned };
}

function simpleStableHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// ── Phase 2: boundaries (head protect + token-budget tail + anchors) ──

/** True if a message is a persisted compaction-summary handoff. */
function isCompactionSummary(m: any): boolean {
  return (
    m?.additional_kwargs?.kind === 'compaction_summary' ||
    m?.id === '__compaction_summary__' ||
    contentText(m?.content).includes('[CONTEXT COMPACTION')
  );
}

/** Total head message count to protect: system prompt (if first) + the first
 *  N non-system messages, where N DECAYS to 0 once a prior compaction exists
 *  (early turns are already in the handoff summary — don't fossilize them). */
function protectHeadSize(messages: BaseMessage[], hasPreviousSummary: boolean): number {
  const head = messages.length && roleOf(messages[0]) === 'system' ? 1 : 0;
  const eff = hasPreviousSummary ? 0 : PROTECT_FIRST_N;
  return head + eff;
}

/** Push a compress-start boundary forward past orphan tool results. */
function alignBoundaryForward(messages: BaseMessage[], idx: number): number {
  while (idx < messages.length && roleOf(messages[idx]) === 'tool') idx++;
  return idx;
}
/** Pull a compress-end boundary backward past a tool-result group to its
 *  parent assistant, so the whole group is summarised together. */
function alignBoundaryBackward(messages: BaseMessage[], idx: number): number {
  if (idx <= 0 || idx >= messages.length) return idx;
  let check = idx - 1;
  while (check >= 0 && roleOf(messages[check]) === 'tool') check--;
  if (check >= 0 && roleOf(messages[check]) === 'assistant' && extractToolCalls(messages[check]).length) return check;
  return idx;
}

function findLastUserIdx(messages: BaseMessage[], headEnd: number): number {
  for (let i = messages.length - 1; i >= headEnd; i--) {
    const m = messages[i];
    if (roleOf(m) === 'user' && !isCompactionSummary(m)) return i;
  }
  return -1;
}
function findLastAssistantIdx(messages: BaseMessage[], headEnd: number): number {
  let lastAny = -1;
  for (let i = messages.length - 1; i >= headEnd; i--) {
    const m = messages[i];
    if (roleOf(m) !== 'assistant') continue;
    if (lastAny < 0) lastAny = i;
    const c = (m as any).content;
    if (typeof c === 'string' && c.trim()) return i;
    if (Array.isArray(c) && c.some((b: any) => typeof b?.text === 'string' && b.text.trim())) return i;
  }
  return lastAny;
}
/** Index after the full turn-pair (user → assistant → tool*) starting at user_idx. */
function findTurnPairEnd(messages: BaseMessage[], userIdx: number): number {
  const n = messages.length;
  let idx = userIdx + 1;
  if (idx >= n || roleOf(messages[idx]) !== 'assistant') return idx;
  idx++;
  while (idx < n && roleOf(messages[idx]) === 'tool') idx++;
  return idx;
}

function ensureLastUserInTail(messages: BaseMessage[], cutIdx: number, headEnd: number): number {
  const lastUser = findLastUserIdx(messages, headEnd);
  if (lastUser < 0 || lastUser >= cutIdx) return cutIdx;
  const adjusted = Math.max(lastUser, headEnd + 1);
  if (adjusted > lastUser) {
    // Clamp would split the turn-pair — push forward so the pair is summarised whole.
    return Math.max(findTurnPairEnd(messages, lastUser), headEnd + 1);
  }
  return adjusted;
}
function ensureLastAssistantInTail(messages: BaseMessage[], cutIdx: number, headEnd: number): number {
  const lastAsst = findLastAssistantIdx(messages, headEnd);
  if (lastAsst < 0 || lastAsst >= cutIdx) return cutIdx;
  return Math.max(alignBoundaryBackward(messages, lastAsst), headEnd + 1);
}

/** Walk backward from the end accumulating tokens until the budget is reached.
 *  Bounded message-count floor, 1.5× soft ceiling, raw-budget re-walk fallback
 *  when the whole transcript fits, and the user/assistant tail anchors. Hermes
 *  `_find_tail_cut_by_tokens`. */
function findTailCutByTokens(messages: BaseMessage[], headEnd: number, tokenBudget: number): number {
  const n = messages.length;
  const availableTail = Math.max(0, n - headEnd - 1);
  const minTailFloor = Math.max(3, Math.min(PROTECT_LAST_N, MAX_TAIL_MESSAGE_FLOOR));
  const compressibleTailCap = Math.max(3, availableTail - 2);
  const minTail = availableTail > 1 ? Math.min(minTailFloor, compressibleTailCap, availableTail) : 0;
  const softCeiling = Math.floor(tokenBudget * 1.5);
  let accumulated = 0;
  let cutIdx = n;
  for (let i = n - 1; i >= headEnd; i--) {
    const tok = msgTokens(messages[i]);
    if (accumulated + tok > softCeiling && n - i >= minTail) break;
    accumulated += tok;
    cutIdx = i;
  }
  // Whole transcript fits the soft ceiling — re-walk with the raw budget so the
  // summariser still gets a worthwhile middle (avoids the no-op compaction loop).
  if (cutIdx <= headEnd && accumulated <= softCeiling && accumulated > 0) {
    let raw = 0;
    for (let j = n - 1; j >= headEnd; j--) {
      const tok = msgTokens(messages[j]);
      if (raw + tok > tokenBudget && n - j >= minTail) {
        cutIdx = j;
        break;
      }
      raw += tok;
      cutIdx = j;
    }
  }
  cutIdx = Math.min(cutIdx, n - minTail);
  if (cutIdx <= headEnd) cutIdx = Math.max(n - minTail, headEnd + 1);
  cutIdx = alignBoundaryBackward(messages, cutIdx);
  cutIdx = ensureLastUserInTail(messages, cutIdx, headEnd);
  cutIdx = ensureLastAssistantInTail(messages, cutIdx, headEnd);
  return Math.max(cutIdx, headEnd + 1);
}

// ── Phase 3: serialize middle turns for the summariser (bounded) ──────

/** Render middle turns into labelled text with per-message + per-args char
 *  caps so the summariser's window isn't blown by one giant tool dump. Hermes
 *  `_serialize_for_summary` (without the redaction layer — Lucky redacts in
 *  the prompt preamble). */
function serializeForSummary(turns: BaseMessage[]): string {
  const cap = (s: string, max: number): string =>
    s.length <= max ? s : `${s.slice(0, CONTENT_HEAD)  }\n...[truncated]...\n${  s.slice(-CONTENT_TAIL)}`;
  const parts: string[] = [];
  for (const m of turns) {
    const role = roleOf(m);
    const text = cap(contentText((m as any).content), CONTENT_MAX);
    if (role === 'tool') {
      parts.push(`[TOOL RESULT ${(m as any).tool_call_id ?? ''}]: ${text}`);
      continue;
    }
    if (role === 'assistant') {
      const tcs = extractToolCalls(m);
      let body = text;
      if (tcs.length) {
        body +=
          `\n[Tool calls:\n${  tcs.map((tc) => `  ${tc.name}(${cap(tc.argsStr, TOOL_ARGS_MAX)})`).join('\n')  }\n]`;
      }
      parts.push(`[ASSISTANT]: ${body}`);
      continue;
    }
    parts.push(`[${role.toUpperCase()}]: ${text}`);
  }
  return parts.join('\n\n');
}

// ── tool-loop guard (kept from the original module) ───────────────────
function isAiMessage(m: any): boolean {
  if (typeof m._getType === 'function' && m._getType() === 'ai') return true;
  return getMsgType(m) === 'ai';
}
function toolFingerprint(ai: any): string {
  const tcs = ai.tool_calls ?? ai.additional_kwargs?.tool_calls ?? [];
  // Name + args only — a fresh tool_call_id on every call must not change the
  // fingerprint, or three identical repeat calls never match (query/compact.ts
  // toolFingerprint parity).
  return tcs
    .map((tc: any) => `${tc.name ?? ''}::${JSON.stringify(tc.args ?? tc.function?.arguments ?? {})}`)
    .sort()
    .join('|');
}
/** 3-strike identical-tool-call loop → abort compaction (surface the loop).
 *  Guard: a tool-less assistant message (empty fingerprint — plain text
 *  replies) breaks the streak; without it three consecutive text-only turns
 *  fingerprint "" === "" === "" and trip the loop, so text-only sessions
 *  could never compact. */
export function detectToolLoop(msgs: BaseMessage[]): boolean {
  const fps: string[] = [];
  for (let i = msgs.length - 1; i >= 0 && fps.length < 3; i--) {
    if (!isAiMessage(msgs[i])) continue;
    const fp = toolFingerprint(msgs[i]);
    if (!fp) return false;
    fps.push(fp);
  }
  return fps.length === 3 && fps[0] === fps[1] && fps[1] === fps[2];
}

// ── static fallback summary (Hermes `_build_static_fallback_summary`) ──
// No LLM call — builds a deterministic text digest of the transcript from
// user asks, tool-action names + file paths, and error text. Used when the
// summariser path is unavailable (failure / cooldown / blocked). Capped to
// `FALLBACK_SUMMARY_MAX_CHARS`; per-line caps keep one giant tool dump from
// crowding out the rest.

const PATH_KEYS = ['file_path', 'path', 'file', 'filepath'];
const SHORT_KEYS = ['command', 'query', 'pattern', 'url', 'subject', 'goal', 'action'];

function parseArgs(argsStr: string): any {
  if (!argsStr) return {};
  try {
    return JSON.parse(argsStr);
  } catch {
    return {};
  }
}

/** Notable scalar values from a tool-call args object: file paths + the single
 *  most informative short key (command/query/pattern/…), for the digest. */
function summarizeToolArgs(args: any): { paths: string[]; hint: string } {
  const paths: string[] = [];
  let hint = '';
  if (args && typeof args === 'object') {
    for (const [k, v] of Object.entries(args)) {
      if (PATH_KEYS.includes(k) && typeof v === 'string') paths.push(v);
      else if (!hint && SHORT_KEYS.includes(k) && typeof v === 'string') hint = `${k}=${v}`;
    }
  }
  return { paths, hint };
}

/** First error-ish line in a tool result (traceback / "error:" / nonzero exit). */
function extractErrorLine(text: string): string {
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (/^(error|traceback|exception|failed|cannot|no such|not found|command exited)/i.test(l)) return l;
    if (/\b(error|exception|errno)\b/i.test(l) && l.length < 200) return l;
  }
  return '';
}

export function buildStaticFallbackSummary(messages: BaseMessage[]): string {
  const lines: string[] = [];
  const filePaths = new Set<string>();
  const errors: string[] = [];
  let totalChars = 0;
  const add = (s: string, perTurnCap: number): void => {
    if (!s || totalChars >= FALLBACK_SUMMARY_MAX_CHARS) return;
    const capped = s.length > perTurnCap ? `${s.slice(0, perTurnCap)}…` : s;
    lines.push(capped);
    totalChars += capped.length;
  };
  for (const m of messages) {
    const role = roleOf(m);
    const text = contentText((m as any).content);
    if (role === 'user') {
      add(`• User: ${text.trim().replace(/\s+/g, ' ')}`, FALLBACK_TURN_MAX_CHARS);
    } else if (role === 'assistant') {
      for (const tc of extractToolCalls(m)) {
        const { paths, hint } = summarizeToolArgs(parseArgs(tc.argsStr));
        paths.forEach((p) => filePaths.add(p));
        add(`• Tool: ${tc.name}${hint ? ` (${hint})` : ''}`, AUTO_FOCUS_TURN_MAX_CHARS);
      }
    } else if (role === 'tool') {
      const err = extractErrorLine(text);
      if (err) errors.push(err);
    }
  }
  const sections = ['# Context Summary (compacted — earlier turns summarized)', ...lines];
  if (filePaths.size) sections.push(`\nKey files touched: ${[...filePaths].slice(0, 40).join(', ')}`);
  if (errors.length)
    {sections.push(
      `\nErrors encountered:\n${errors
        .slice(-10)
        .map((e) => `- ${e}`)
        .join('\n')}`
    );}
  let out = sections.join('\n');
  if (out.length > FALLBACK_SUMMARY_MAX_CHARS) out = out.slice(0, FALLBACK_SUMMARY_MAX_CHARS);
  return out;
}

// ── main entry ────────────────────────────────────────────────────────

export interface CompactOptions {
  /** Real compaction threshold in tokens (drives tail budget + summary budget). */
  thresholdTokens: number;
  /** Model context window (drives the absolute summary-token ceiling). */
  contextWindow: number;
  /** User-tunable summary-token cap (`cfg.compaction.summaryMaxTokens`). */
  summaryMaxTokens: number;
  /** Tool-output trim char bound (post-assembly trim, `cfg.compaction.toolOutputTrimChars`). */
  toolOutputTrimChars: number;
  /** BPE token estimator (the loop's `countTokens`). */
  tokenCount: (s: string) => number;
  /** Manual `/compact` (CC parity): force summarization even when the whole
   *  transcript fits the auto tail budget — keep only a minimal recent tail
   *  and summarize the rest, instead of bailing with "nothing to compress".
   *  Auto-compaction leaves this off so it stays a no-op until the threshold
   *  is genuinely reached. */
  force?: boolean;
}

/** Compress `messages` into head + summary + token-budgeted tail. Returns the
 *  new list (with `RemoveMessage` purge sentinels for any dropped tool rows
 *  prepended), or `null` to signal "skip compaction this turn" (tool loop /
 *  summariser failure / nothing to compress). Caller (`runCompaction`) owns
 *  the lock, cooldown gate, fallback, and fast-resume. */
export async function compactMessages(
  messages: BaseMessage[],
  prompt: string,
  llmCall: (msgs: any[]) => Promise<any>,
  opts: CompactOptions
): Promise<BaseMessage[] | null> {
  if (detectToolLoop(messages)) return null;

  const hasPreviousSummary = messages.some(isCompactionSummary);

  // Phase 1 — cheap pre-pass.
  const tailBudget = Math.floor(opts.thresholdTokens * SUMMARY_TARGET_RATIO);
  let working = pruneOldToolResults(messages, PROTECT_LAST_N, tailBudget).messages;

  // Phase 2 — boundaries.
  let compressStart = alignBoundaryForward(working, protectHeadSize(working, hasPreviousSummary));
  let compressEnd = findTailCutByTokens(working, compressStart, tailBudget);
  if (compressStart >= compressEnd) {
    // Auto-compaction: nothing worth compressing (the tail budget covers the
    // whole transcript). Manual `/compact` (force) overrides this — keep only
    // a minimal recent tail and summarize everything else, so the command
    // always shrinks context regardless of the threshold (CC parity).
    if (!opts.force) return null;
    const minTail = Math.max(2, Math.min(PROTECT_LAST_N, MAX_TAIL_MESSAGE_FLOOR));
    compressEnd = Math.max(compressStart + 1, working.length - minTail);
    compressEnd = alignBoundaryBackward(working, compressEnd);
    compressEnd = ensureLastUserInTail(working, compressEnd, compressStart);
    compressEnd = ensureLastAssistantInTail(working, compressEnd, compressStart);
    if (compressStart >= compressEnd) return null;
  }

  // Rehydrate iterative-update window: drop a persisted handoff summary from
  // the middle so we don't re-serialize it as a fresh turn.
  const summaryIdx = working.findIndex((m, i) => i >= compressStart && i < compressEnd && isCompactionSummary(m));
  if (summaryIdx >= 0) {
    working = working.slice(0, summaryIdx).concat(working.slice(summaryIdx + 1));
    compressStart = alignBoundaryForward(working, protectHeadSize(working, true));
  }

  const turns = working.slice(compressStart, compressEnd);
  if (!turns.length) return null;

  // Phase 3 — summarise the middle (scaled budget).
  const summaryMax = Math.min(opts.summaryMaxTokens || opts.contextWindow * 0.05, opts.contextWindow * 0.05);
  const budget = Math.max(MIN_SUMMARY_TOKENS, Math.min(Math.floor(listTokens(turns) * SUMMARY_RATIO), summaryMax));
  let summary = '';
  try {
    const res = await llmCall([
      { role: 'system', content: 'You are a careful conversation summarizer.' },
      { role: 'user', content: `${prompt}\n\n---\n\n${serializeForSummary(turns)}` },
    ]);
    summary = stripCompactionMarkers(typeof res.content === 'string' ? res.content : String(res.content ?? ''));
  } catch {
    return null; // orchestrator inserts the static fallback
  }
  if (!summary) return null;
  if (opts.tokenCount(summary) > budget) {
    // Char-approximate truncation to the budget (BPE ≈ chars/4).
    summary = `${summary.slice(0, Math.max(0, budget * CHARS_PER_TOKEN))  }...`;
  }

  // Phase 4 — assemble. Summary is a user-role handoff (Lucky's existing
  // `__compaction_summary__` id contract that runCompaction extracts).
  const summaryMsg = new HumanMessage({
    content: `${summary}\n\n${SUMMARY_END_MARKER}`,
    id: '__compaction_summary__',
    additional_kwargs: { kind: 'compaction_summary', before: messages.length, after: 0 },
  });
  const head = working.slice(0, compressStart);
  const tail = working.slice(compressEnd);
  const assembled: BaseMessage[] = [...head, summaryMsg, ...tail];

  // Sanitize tool pairs (drop/backfill orphans created by the split) and
  // attach purge sentinels for dropped tool rows.
  const { messages: clean, removals } = sanitizeToolMessages(assembled);
  // CC `summarizeMetadata.messagesSummarized` = the number of messages fed to
  // the summariser (the middle turns), rendered as "Summarized N messages".
  summaryMsg.additional_kwargs = {
    ...summaryMsg.additional_kwargs,
    before: messages.length,
    after: clean.length,
    summarized: turns.length,
  };

  return [...removals, ...clean];
}
