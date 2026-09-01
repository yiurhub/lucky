import type { BaseMessage } from '@langchain/core/messages';
import { HumanMessage, ToolMessage } from '@langchain/core/messages';
import { getMsgType } from '../graph/index.js';
import { projectContentBlock } from '../query/call-model.js';

/** Hermes `tool_result_classification.py` NO_EFFECT_TOOL_NAMES parity —
 *  tools whose interrupted/dangling execution is safe to discard (cannot
 *  mutate external or session state). Unknown/plugin/MCP tools stay
 *  effect-capable by default. */
const NO_EFFECT_TOOLS = new Set(['read', 'glob', 'grep', 'session_search', 'web_search']);

/**
 * Read-path seal for every LLM call site. Verbatim port of two proven
 * upstream mechanisms:
 *
 *   - CC `utils/messages.ts:isNotEmptyMessage` — strip messages whose
 *     content is empty or matches NO_CONTENT / INTERRUPT sentinels.
 *   - Hermes `agent_runtime_helpers.py:repair_message_sequence` —
 *     collapse consecutive same-role messages, drop orphan tool results.
 *
 * The `Received: {}` MESSAGE_COERCION_FAILURE we keep hitting is a
 * LangGraph artefact: `RemoveMessage({id: undefined})` serializes as `{}`
 * and survives in the checkpoint channel across turns. `safeMessagesReducer`
 * in `state.ts` blocks NEW `{}` entries from being written, but LangGraph
 * reads `state.messages` directly on every node entry, bypassing the reducer
 * — so a `{}` already persisted in an old checkpoint survives every read
 * until the next write clears it. This filter is the seal: every LLM call
 * site filters through it BEFORE handing messages to the provider, so no
 * `{}` ever reaches the wire regardless of what the checkpoint holds.
 *
 * `Array.isArray` guard runs first (corrupt `channel_values.messages` can
 * be `{}` instead of `[]` — getState() throws without the guard).
 */

/** Shallow clone that keeps the BaseMessage prototype. A plain spread
 *  (`{...m}`) copies own enumerable props but drops the class, so the
 *  `tool_calls` getter (on BaseMessage.prototype, reads lc_kwargs) and
 *  `_getType()` vanish — every AI message then looks tool_calls-less to the
 *  provider adapter, orphaning every tool result (`400 tool id not found`).
 *  Restoring the prototype + copying own props keeps both working. */
function cloneMessage(m: any): any {
  const c = Object.create(Object.getPrototypeOf(m) ?? Object.prototype);
  Object.assign(c, m);
  return c;
}

const NO_CONTENT_MESSAGE = '(no content)';
const INTERRUPT_MESSAGE_FOR_TOOL_USE = '[Request interrupted by user]';

/** CC `utils/messages.ts:isNotEmptyMessage` verbatim port. Returns true
 *  for messages that have meaningful content. LangGraph messages don't
 *  use the `type: "progress" | "attachment" | "system"` UI discriminator
 *  CC has — every LangGraph message has a `_getType` role marker. */
function isNotEmptyMessage(m: any): boolean {
  if (typeof m?.content === 'string') {
    const trimmed = m.content.trim();
    if (trimmed.length === 0) return false;
    if (trimmed === NO_CONTENT_MESSAGE) return false;
    if (trimmed === INTERRUPT_MESSAGE_FOR_TOOL_USE) return false;
    return true;
  }
  if (Array.isArray(m?.content)) {
    if (m.content.length === 0) return false;
    // Multi-block messages (text + tool_use / tool_result) — always
    // meaningful, even if a single text block is empty.
    if (m.content.length > 1) return true;
    const block = m.content[0];
    if (!block || typeof block !== 'object') return true; // unknown block shape → keep
    if (block.type !== 'text') return true; // non-text single block (image, tool_use, etc.)
    const text = typeof block.text === 'string' ? block.text.trim() : '';
    return text.length > 0 && text !== NO_CONTENT_MESSAGE && text !== INTERRUPT_MESSAGE_FOR_TOOL_USE;
  }
  // No content field at all — likely the `{}` corruption. Drop.
  return false;
}

/** CC `utils/messages.ts:isNotEmptyMessage` AND Hermes's structural
 *  validator combined: keep messages that have BOTH a recognisable role
 *  AND meaningful content. Anything that fails either test is dropped.
 *  Structural check covers the literal `{}` symptom; content check covers
 *  CC's NO_CONTENT / INTERRUPT sentinels and Hermes's `_empty_*_synthetic`
 *  flagged scaffolding. */
export function filterValidMessages(messages: BaseMessage[] | undefined | null): BaseMessage[] {
  if (!Array.isArray(messages)) return [];
  return (messages as any[]).filter((m) => {
    if (!m || typeof m !== 'object') return false;
    // The exact symptom "Received: {}" — no type / no _getType / no kwargs /
    // no content / no lc wrapper / no tool_calls.
    if (!m.type && !m._getType && !m.kwargs && !m.content && !m.lc && !m.tool_calls) return false;
    if (!getMsgType(m)) return false;
    if (!isNotEmptyMessage(m)) return false;
    return true;
  });
}

/** Hermes `agent_runtime_helpers.py:repair_message_sequence` pass 0+1
 *  port. Collapses consecutive same-role messages (rare with LangGraph's
 *  paired tool result invariant, but the subagent / cron / live2d paths
 *  can append two AIMessages back-to-back) and drops orphan tool results
 *  whose `tool_call_id` doesn't match any preceding assistant tool_call.
 *  Returns a NEW array — never mutates input. Pure, safe for hot-path. */
export function repairMessageSequence(messages: BaseMessage[] | undefined | null): BaseMessage[] {
  const valid = filterValidMessages(messages);
  if (valid.length === 0) return [];

  // Pass 0: merge consecutive assistant messages.
  const declaredIds = new Set<string>();
  const merged: BaseMessage[] = [];
  for (const raw of valid as any[]) {
    const t = getMsgType(raw);
    const last = merged[merged.length - 1] as any;
    if (t === 'ai' && last && getMsgType(last) === 'ai') {
      // Union tool_calls.
      const lastIds = (last.tool_calls ?? []).map((tc: any) => tc?.id).filter(Boolean);
      const newIds = (raw.tool_calls ?? []).map((tc: any) => tc?.id).filter(Boolean);
      const seen = new Set<string>(lastIds);
      const additional = (raw.tool_calls ?? []).filter((tc: any) => tc?.id && !seen.has(tc.id));
      if (additional.length) {
        last.tool_calls = [...(last.tool_calls ?? []), ...additional];
      }
      for (const id of newIds) declaredIds.add(id);
      for (const id of lastIds) declaredIds.add(id);
      // Concatenate content.
      const concatContent = (a: any, b: any): any => {
        if (typeof a === 'string' && typeof b === 'string') return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
        if (typeof a === 'string' && Array.isArray(b)) return [{ type: 'text', text: a }, ...b];
        if (Array.isArray(a) && typeof b === 'string') return [...a, { type: 'text', text: b }];
        return b;
      };
      last.content = concatContent(last.content, raw.content);
      // Anthropic input-schema guard: an assistant message may carry at most
      // ONE content block with a `signature` (thinking). The merge
      // concatenates content, so two thinking+sig blocks from consecutive AIs
      // would land in one message and the provider 400s with "multiple
      // signatures detected in assistant message content". Keep only the
      // LAST thinking block (the continuation's own reasoning — earlier
      // thinking is stale), moved to the front (canonical content order).
      last.content = dedupeSignatures(last.content);
    } else {
      const cloned = cloneMessage(raw);
      merged.push(cloned as BaseMessage);
      if (t === 'ai') {
        for (const tc of (raw.tool_calls ?? []) as any[]) if (tc?.id) declaredIds.add(tc.id);
      }
    }
  }

  // Pass 1: drop orphan tool results.
  let cleaned = merged.filter((raw) => {
    const t = getMsgType(raw);
    if (t !== 'tool') return true;
    const tcId = (raw as any).tool_call_id;
    return typeof tcId === 'string' && declaredIds.has(tcId);
  });

  // Final tool-turn contiguity guard — the bulletproof pass that makes
  // MiniMax/OpenAI error 2013 ("tool call result does not follow tool call")
  // structurally impossible at the wire, regardless of which upstream path
  // produced the malformed sequence. Upstream (sanitize.ts Pass 3) handles
  // the common interrupted-turn case via a tail-append; this walks the full
  // sequence positionally and enforces: every tool result sits immediately
  // after the AI that declared its id (orphan results dropped, unanswered
  // ids backfilled with stubs right before the interrupting message).
  cleaned = enforceToolTurnContiguity(cleaned as any[]) as BaseMessage[];

  // Verbatim port of Hermes's `_ensure_compressed_has_user_turn`: providers
  // (Anthropic 400 "输入不能为空", OpenAI empty-messages 400, strict Jinja
  // templates) reject an LLM payload with no human turn at all. Cron / task
  // scratch sessions can land in that state if their placeholder human
  // message was already filtered out upstream — without this guard the
  // provider 400s and the turn dies before any reply is produced. If the
  // original list had a real user turn we re-append its clone; if not
  // (every conversation opens with a user request in practice) a
  // continuation marker is appended instead.
  // ponytail: cheap O(n) scan per LLM call; upgrade only if profiling shows it.
  if (!cleaned.some((m) => getMsgType(m) === 'human')) {
    for (let i = (valid as any[]).length - 1; i >= 0; i--) {
      const m: any = (valid as any[])[i];
      if (getMsgType(m) === 'human') {
        cleaned.push(cloneMessage(m));
        return cleaned;
      }
    }
    cleaned.push(new HumanMessage({ content: 'Continue from the conversation context above.' }));
  }
  return cleaned;
}

/** Final tool-turn contiguity guard — the bulletproof pass that makes
 *  MiniMax/OpenAI error 2013 ("tool call result does not follow tool call")
 *  structurally impossible at the wire, regardless of which upstream path
 *  produced the malformed sequence. Upstream (sanitize.ts Pass 3) handles
 *  the common interrupted-turn case via a tail-append; this walks the full
 *  sequence positionally and enforces:
 *   - drops tool results whose id isn't in the immediately-preceding AI's
 *     declared set (orphan from a malformed checkpoint, or a result that
 *     arrives before its declaring AI);
 *   - inserts stub ToolMessages for any AI tool_call_id that has no matching
 *     result by the time the next non-tool message arrives (so the AI's
 *     tool turn stays contiguous).
 *  Cheap O(n) scan per LLM call. */
function enforceToolTurnContiguity(messages: BaseMessage[]): BaseMessage[] {
  const out: BaseMessage[] = [];
  let pendingIds = new Set<string>();
  const declaredIdsOf = (m: any): string[] => {
    const ids: string[] = [];
    const push = (id?: string) => {
      if (id && !ids.includes(id)) ids.push(id);
    };
    for (const tc of m.tool_calls ?? []) push(tc?.id);
    for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if ((b?.type === 'tool_use' || b?.type === 'server_tool_use') && b.id) push(b.id);
      }
    }
    return ids;
  };
  for (const raw of messages as any[]) {
    const t = getMsgType(raw);
    if (t === 'ai') {
      // Flush still-pending unanswered ids as stubs BEFORE this AI
      // (the previous AI's tool turn ended without results — backfill so
      // the provider sees a complete tool turn for the previous AI).
      if (pendingIds.size) {
        for (const id of pendingIds) {
          out.push(new ToolMessage({ content: '(no result)', tool_call_id: id }));
        }
        pendingIds = new Set();
      }
      pendingIds = new Set(declaredIdsOf(raw));
      out.push(raw);
      continue;
    }
    if (t === 'tool') {
      const id = (raw as any).tool_call_id ?? (raw as any).lc_kwargs?.tool_call_id;
      if (typeof id !== 'string' || !pendingIds.has(id)) {
        // Orphan (no preceding AI declared this id, or result before its AI).
        // Drop — the provider would 2013 otherwise.
        continue;
      }
      pendingIds.delete(id);
      out.push(raw);
      continue;
    }
    // Human / System / other — backfill stubs for the AI's unanswered ids
    // so the tool turn stays contiguous and the non-tool starts fresh.
    if (pendingIds.size) {
      for (const id of pendingIds) {
        out.push(new ToolMessage({ content: '(no result)', tool_call_id: id }));
      }
      pendingIds = new Set();
    }
    out.push(raw);
  }
  if (pendingIds.size) {
    for (const id of pendingIds) {
      out.push(new ToolMessage({ content: '(no result)', tool_call_id: id }));
    }
  }
  return out;
}

/** Hermes `replay_cleanup.py` `strip_dangling_tool_call_tail` parity. A trailing
 *  assistant(tool_calls) with no matching tool results means the turn died
 *  mid-call (killed server / SIGKILL) — the last persisted row is the
 *  assistant that issued the calls. Unlike the normal-read contiguity guard
 *  (which backfills `(no result)` stubs), recovery must not let the model
 *  re-issue the call blind: side-effecting calls are kept as UNKNOWN tool
 *  results ("inspect state before retrying"), read-only calls are dropped.
 *  Only acts on the tail — a completed assistant→tool pair (any answers
 *  present) is left untouched so mid-progress tool loops still resume. */
export function stripDanglingToolCallTail(messages: BaseMessage[]): BaseMessage[] {
  if (!messages.length) return messages;
  const last = messages[messages.length - 1] as any;
  if (getMsgType(last) !== 'ai') return messages;
  const tcs = (last.tool_calls ?? last.additional_kwargs?.tool_calls ?? []) as Array<{
    id?: string;
    name?: string;
    function?: { name?: string };
  }>;
  if (!tcs.length) return messages;
  if (!tcs.some((tc) => !NO_EFFECT_TOOLS.has(tc?.name ?? tc?.function?.name ?? ''))) {
    // All read-only — nothing could have executed; drop the hollow tail.
    return messages.slice(0, -1);
  }
  // Side-effecting call(s) may have executed — keep the assistant and mark
  // each call's effect UNKNOWN so the model inspects state instead of
  // re-executing blind (hermes #49201 reboot-loop fix).
  const out = messages.slice();
  for (const tc of tcs) {
    const name = tc?.name ?? tc?.function?.name ?? 'unknown';
    const sideEffecting = !NO_EFFECT_TOOLS.has(name);
    out.push(
      new ToolMessage({
        content: sideEffecting
          ? '[Orphan recovery: this tool may have executed before the previous turn stopped; its effect is UNKNOWN. Inspect current state before retrying.]'
          : '[Orphan recovery: this read-only tool did not complete and had no effect.]',
        tool_call_id: String(tc?.id ?? ''),
        name,
        additional_kwargs: { effect_disposition: sideEffecting ? 'unknown' : 'none' },
      } as any)
    );
  }
  return out;
}

/** Anthropic input-schema guard for the AI-merge: an assistant message may
 *  carry at most ONE thinking block with a `signature`. Merging consecutive
 *  AIs concatenates content, so two thinking+sig blocks would land in one
 *  message and the provider 400s ("multiple signatures detected in assistant
 *  message content"). Keeps only the LAST signature-bearing thinking block
 *  (the continuation's own reasoning — earlier thinking is stale), moved to
 *  the front (canonical Anthropic content order). */
function dedupeSignatures(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  let lastThinking = -1;
  for (let i = 0; i < content.length; i++) {
    const b: any = content[i];
    if (b && typeof b === 'object' && b.type === 'thinking' && typeof b.signature === 'string') lastThinking = i;
  }
  if (lastThinking < 0) return content;
  const kept: any[] = [];
  for (let i = 0; i < content.length; i++) {
    const b: any = content[i];
    if (i !== lastThinking && b && typeof b === 'object' && b.type === 'thinking' && typeof b.signature === 'string')
      {continue;}
    kept.push(b);
  }
  const idx = kept.indexOf(content[lastThinking]);
  if (idx > 0) {
    const survivor = kept.splice(idx, 1)[0];
    kept.unshift(survivor);
  }
  return kept;
}

/** Verbatim port of Hermes's `_ensure_compressed_has_user_turn`. Re-exported
 *  so call sites that don't carry the pre-clean originals can still guarantee
 *  a user turn survives. */
export function ensureHumanTurn(messages: BaseMessage[]): BaseMessage[] {
  if (messages.some((m) => getMsgType(m) === 'human')) return messages;
  return [...messages, new HumanMessage({ content: 'Continue from the conversation context above.' })];
}

/** Hermes `_sanitize_replay_block` parity — whitelist (not blacklist) per
 *  block type. Streaming-fragment residue (an `AIMessageChunk` accumulator
 *  that never closed) and stale checkpoints often carry blocks with an
 *  UNRECOGNISED type or a recognised type with output-only fields that
 *  the input schema rejects (`400 messages[N].content[M].type`). The
 *  filter drops any block that isn't in the input-schema whitelist and
 *  rebuilds the recognised ones with only the fields the schema allows.
 *  Returns `null` to signal "drop this block". */
const VALID_TYPES = new Set([
  'text',
  'input_text',
  'output_text',
  'tool_use',
  'tool_result',
  'image',
  'image_url',
  'video',
  'video_url',
  'thinking',
  'redacted_thinking',
  // Reasoning-typed markers (OpenRouter / OpenAI-compat gateways) — admitted
  // only to be rebuilt into the wire-canonical `thinking` block below, so
  // reasoning history survives the whitelist instead of dropping as unknown.
  'reasoning',
  'reasoning_content',
]);

function sanitizeContentBlock(b: any): any | null {
  if (!b || typeof b !== 'object') return null;
  const t = typeof b.type === 'string' ? b.type : '';
  if (!t || !VALID_TYPES.has(t)) return null;
  // `input_text` / `output_text` are OpenAI Responses-API shapes; the wire
  // schemas accept them as `text` blocks with their content in `text`.
  // Normalise to `text` so the Anthropic-compatible payload doesn't trip
  // a `type not allowed` rejection.
  if (t === 'input_text' || t === 'output_text') {
    return { type: 'text', text: typeof b.text === 'string' ? b.text : '' };
  }
  if (t === 'tool_use') {
    if (!b.id || !b.name) return null;
    const out: any = { type: 'tool_use', id: String(b.id), name: String(b.name), input: b.input ?? {} };
    if (b.cache_control && typeof b.cache_control === 'object') out.cache_control = b.cache_control;
    return out;
  }
  if (t === 'tool_result') {
    if (!b.tool_use_id) return null;
    const out: any = { type: 'tool_result', tool_use_id: String(b.tool_use_id), content: b.content ?? '' };
    if (b.is_error === true) out.is_error = true;
    if (b.cache_control && typeof b.cache_control === 'object') out.cache_control = b.cache_control;
    return out;
  }
  if (t === 'image') {
    if (!b.source || typeof b.source !== 'object') return null;
    return { type: 'image', source: b.source };
  }
  if (t === 'image_url') {
    // OpenAI-compatible vision shape — { image_url: { url: data:|https: } }.
    // This is what the standard converter sends for images on the openai /
    // ollama transports; without it the block was dropped as unknown and the
    // model saw text-only turns ("user didn't provide an image").
    if (!b.image_url || typeof b.image_url !== 'object' || typeof b.image_url.url !== 'string' || !b.image_url.url)
      {return null;}
    const out: any = { type: 'image_url', image_url: { url: b.image_url.url } };
    if (b.cache_control && typeof b.cache_control === 'object') out.cache_control = b.cache_control;
    return out;
  }
  if (t === 'video') {
    // Anthropic video block (MiniMax M3) — same source shape as `image`.
    if (!b.source || typeof b.source !== 'object') return null;
    return { type: 'video', source: b.source };
  }
  if (t === 'video_url') {
    // OpenAI-compatible video shape — { video_url: { url: data:|https: } }.
    if (!b.video_url || typeof b.video_url !== 'object' || typeof b.video_url.url !== 'string' || !b.video_url.url)
      {return null;}
    const out: any = { type: 'video_url', video_url: { url: b.video_url.url } };
    if (b.cache_control && typeof b.cache_control === 'object') out.cache_control = b.cache_control;
    return out;
  }
  if (t === 'thinking' || t === 'reasoning' || t === 'reasoning_content' || t === 'text') {
    // Same block semantics as the wire projection (query/call-model
    // projectContentBlock): the type marker decides the class and the payload
    // rides whichever field the provider used. A reasoning-carrying block
    // rebuilds as `thinking` — the old `b.thinking ?? ''` flattened history
    // to an empty payload whenever the text sat in content/text/reasoning —
    // and never surfaces as body text; text-class stays body text.
    const { kind, text } = projectContentBlock(b);
    if (kind === 'thinking') {
      const out: any = { type: 'thinking', thinking: text };
      if (typeof b.signature === 'string') out.signature = b.signature;
      return out;
    }
    const out: any = { type: 'text', text };
    if (Array.isArray(b.citations) && b.citations.length > 0) out.citations = b.citations;
    if (b.cache_control && typeof b.cache_control === 'object') out.cache_control = b.cache_control;
    return out;
  }
  if (t === 'redacted_thinking') {
    if (typeof b.data !== 'string') return null;
    return { type: 'redacted_thinking', data: b.data };
  }
  return null;
}

/** Hermes `anthropic_adapter.py:_sanitize_replay_block` port — drop every
 *  content block whose `type` isn't part of the input-schema whitelist AND
 *  rebuild the surviving ones with only allowed fields. Replaces the old
 *  typeless-only filter: cases like "type is present but the value isn't
 *  recognised" or "type is recognised but a sibling output-only field is
 *  attached" all reject with `400 messages[N].content[M].type` against
 *  MiniMax / Anthropic / OpenAI-compatible providers. */
export function sanitizeContentBlocks(messages: BaseMessage[]): BaseMessage[] {
  return (messages as any[]).map((m) => {
    if (!Array.isArray(m?.content)) return m as BaseMessage;
    const kept: any[] = [];
    let changed = false;
    for (const block of m.content as any[]) {
      const sanitized = sanitizeContentBlock(block);
      if (sanitized === null) {
        changed = true;
        continue;
      }
      if (sanitized !== block) changed = true;
      kept.push(sanitized);
    }
    if (!changed) return m as BaseMessage;
    if (kept.length === 0) {
      // No salvageable blocks — fall back to a placeholder text block so
      // the role discriminator still resolves on the wire. Providers
      // reject empty array content but accept a single text block.
      const c = cloneMessage(m);
      c.content = [{ type: 'text', text: '' }];
      return c as BaseMessage;
    }
    const c = cloneMessage(m);
    c.content = kept;
    return c as BaseMessage;
  });
}
