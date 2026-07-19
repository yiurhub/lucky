import type { BaseMessage } from "@langchain/core/messages";
import { HumanMessage } from "@langchain/core/messages";
import { getMsgType } from "./nodes.js";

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

const NO_CONTENT_MESSAGE = "(no content)";
const INTERRUPT_MESSAGE_FOR_TOOL_USE = "[Request interrupted by user]";

/** CC `utils/messages.ts:isNotEmptyMessage` verbatim port. Returns true
 *  for messages that have meaningful content. LangGraph messages don't
 *  use the `type: "progress" | "attachment" | "system"` UI discriminator
 *  CC has — every LangGraph message has a `_getType` role marker. */
function isNotEmptyMessage(m: any): boolean {
  if (typeof m?.content === "string") {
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
    if (!block || typeof block !== "object") return true; // unknown block shape → keep
    if (block.type !== "text") return true; // non-text single block (image, tool_use, etc.)
    const text = typeof block.text === "string" ? block.text.trim() : "";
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
    if (!m || typeof m !== "object") return false;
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
    if (t === "ai" && last && getMsgType(last) === "ai") {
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
        if (typeof a === "string" && typeof b === "string") return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
        if (typeof a === "string" && Array.isArray(b)) return [{ type: "text", text: a }, ...b];
        if (Array.isArray(a) && typeof b === "string") return [...a, { type: "text", text: b }];
        return b;
      };
      last.content = concatContent(last.content, raw.content);
    } else {
      const cloned = { ...raw };
      merged.push(cloned as BaseMessage);
      if (t === "ai") {
        for (const tc of (raw.tool_calls ?? []) as any[]) if (tc?.id) declaredIds.add(tc.id);
      }
    }
  }

  // Pass 1: drop orphan tool results.
  const cleaned = merged.filter((raw) => {
    const t = getMsgType(raw);
    if (t !== "tool") return true;
    const tcId = (raw as any).tool_call_id;
    return typeof tcId === "string" && declaredIds.has(tcId);
  });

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
  if (!cleaned.some((m) => getMsgType(m) === "human")) {
    for (let i = (valid as any[]).length - 1; i >= 0; i--) {
      const m: any = (valid as any[])[i];
      if (getMsgType(m) === "human") {
        cleaned.push({ ...m });
        return cleaned;
      }
    }
    cleaned.push(new HumanMessage({ content: "Continue from the conversation context above." }));
  }
  return cleaned;
}

/** Verbatim port of Hermes's `_ensure_compressed_has_user_turn`. Re-exported
 *  so call sites that don't carry the pre-clean originals can still guarantee
 *  a user turn survives. */
export function ensureHumanTurn(messages: BaseMessage[]): BaseMessage[] {
  if (messages.some((m) => getMsgType(m) === "human")) return messages;
  return [...messages, new HumanMessage({ content: "Continue from the conversation context above." })];
}