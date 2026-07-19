import { Command, interrupt, REMOVE_ALL_MESSAGES, isGraphInterrupt, Overwrite } from "@langchain/langgraph";
import type { GraphError } from "./state.js";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, RemoveMessage, type BaseMessage } from "@langchain/core/messages";
import type { ProviderTransport } from "./transports/index.js";
import type { StructuredTool } from "@langchain/core/tools";
import { DEFAULT_SESSION, type AgentStateType, type ToolApproval } from "./state.js";
import { tools, toolMeta, InteractiveType } from "./tools.js";
import { evaluateToolApproval, applyPermissionUpdates, extractBashPrefix, getAcceptEditsBashVerdict, type PermissionRuleValue, type PermissionOption, type PermissionUpdateDestination } from "./permissions.js";
import { getModeSnapshot } from "./mode-store.js";
import * as registry from "./registry.js";
import { getSessionPersona, loadConfig, getLuckyDir } from "@/config/index.js";
import { countTokens } from "@/utils/token-utils.js";
import { dispatch, EVENTS } from "@/services/events.js";
import { isMediaBlock } from "@/services/blobs.js";
import { existsSync, readFileSync } from "fs";
import { readFile } from "fs/promises";
import { createPatch } from "diff";
import { join } from "path";
import logger from "@/utils/logger.js";

const log = logger("graph");

const REMOVE_ALL_MSG = new RemoveMessage({ id: REMOVE_ALL_MESSAGES });

/** Compute a unified diff previewing a mutating file tool's proposed change, so
 *  the approval dialog can show what is about to happen before it runs. Reads
 *  the current file (treated as empty when new/missing) and diffs it against
 *  the post-edit content derived from the tool args — `write`/`edit_persona`
 *  replace wholesale, `edit` splices `old_string`→`new_string` with quote
 *  normalization, `update` applies its line-range splice. Returns "" for tools
 *  or args we can't render, which the dialog reads as "no diff pane". */
async function computeApprovalDiff(toolName: string, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.file_path === "string" ? args.file_path : typeof args.path === "string" ? args.path : "";
  if (!path) return "";
  let oldContent = "";
  try {
    oldContent = await readFile(path, "utf-8");
  } catch {
    /* new or unreadable file → diff against empty */
  }
  let newContent: string;
  if (toolName === "write" || toolName === "edit_persona") {
    if (typeof args.content !== "string") return "";
    newContent = args.content;
  } else if (toolName === "edit") {
    // CC FileEditTool semantics: exact-string replacement of `old_string` with
    // `new_string`. `replace_all` rewrites every match. `old_string` is
    // matched against the on-disk content with the same curly→straight quote
    // fallback the tool body uses, so the approval preview matches what the
    // tool will actually write. Empty oldContent → can't match, show empty diff.
    if (typeof args.old_string !== "string" || typeof args.new_string !== "string") return "";
    if (oldContent.length === 0) return "";
    const actual = diffFindActualString(oldContent, args.old_string);
    if (actual === null) return "";
    const finalNew = diffPreserveQuoteStyle(args.old_string, actual, args.new_string);
    const replaceAll = args.replace_all === true;
    newContent = replaceAll
      ? oldContent.split(actual).join(finalNew)
      : oldContent.replace(actual, finalNew);
  } else if (toolName === "update") {
    // `update` is line-range: splice [startLine, startLine+lines) of the
    // on-disk content with `content`'s lines — mirrors writeFile so the
    // approval preview matches what the tool will actually write.
    if (typeof args.content !== "string") return "";
    const startLine = typeof args.startLine === "number" ? args.startLine : 0;
    const lines = typeof args.lines === "number" ? args.lines : 0;
    const oldSplit = oldContent.split("\n");
    newContent = [
      ...oldSplit.slice(0, startLine),
      ...args.content.split("\n"),
      ...oldSplit.slice(startLine + lines),
    ].join("\n");
  } else {
    return "";
  }
  if (oldContent === newContent) return "";
  return createPatch(path, oldContent, newContent, "current", "proposed");
}

// Curly→straight quote constants — mirrors tools.ts so the approval preview
// matches what editTool will actually splice. Kept local to avoid dragging
// the full edit tool machinery into this preview path.
const DIFF_LEFT_SINGLE_CURLY = "‘";
const DIFF_RIGHT_SINGLE_CURLY = "’";
const DIFF_LEFT_DOUBLE_CURLY = "“";
const DIFF_RIGHT_DOUBLE_CURLY = "”";

function diffNormalizeQuotes(s: string): string {
  return s
    .replaceAll(DIFF_LEFT_SINGLE_CURLY, "'")
    .replaceAll(DIFF_RIGHT_SINGLE_CURLY, "'")
    .replaceAll(DIFF_LEFT_DOUBLE_CURLY, '"')
    .replaceAll(DIFF_RIGHT_DOUBLE_CURLY, '"');
}

function diffFindActualString(fileContent: string, searchString: string): string | null {
  if (fileContent.includes(searchString)) return searchString;
  const nSearch = diffNormalizeQuotes(searchString);
  const nFile = diffNormalizeQuotes(fileContent);
  const idx = nFile.indexOf(nSearch);
  if (idx === -1) return null;
  return fileContent.substring(idx, idx + searchString.length);
}

const DIFF_OPENING_CONTEXT = new Set([" ", "\t", "\n", "\r", "(", "[", "{", "—", "–"]);
function diffIsOpeningContext(chars: string[], i: number): boolean {
  if (i === 0) return true;
  const prev = chars[i - 1];
  return prev !== undefined && DIFF_OPENING_CONTEXT.has(prev);
}

function diffApplyCurlyDouble(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') out.push(diffIsOpeningContext(chars, i) ? DIFF_LEFT_DOUBLE_CURLY : DIFF_RIGHT_DOUBLE_CURLY);
    else out.push(chars[i]!);
  }
  return out.join("");
}

function diffApplyCurlySingle(s: string): string {
  const chars = [...s];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "'") { out.push(chars[i]!); continue; }
    const prev = i > 0 ? chars[i - 1] : undefined;
    const next = i < chars.length - 1 ? chars[i + 1] : undefined;
    const prevIsLetter = prev !== undefined && /\p{L}/u.test(prev);
    const nextIsLetter = next !== undefined && /\p{L}/u.test(next);
    if (prevIsLetter && nextIsLetter) out.push(DIFF_RIGHT_SINGLE_CURLY);
    else out.push(diffIsOpeningContext(chars, i) ? DIFF_LEFT_SINGLE_CURLY : DIFF_RIGHT_SINGLE_CURLY);
  }
  return out.join("");
}

function diffPreserveQuoteStyle(oldString: string, actualOldString: string, newString: string): string {
  if (oldString === actualOldString) return newString;
  const hasDouble = actualOldString.includes(DIFF_LEFT_DOUBLE_CURLY) || actualOldString.includes(DIFF_RIGHT_DOUBLE_CURLY);
  const hasSingle = actualOldString.includes(DIFF_LEFT_SINGLE_CURLY) || actualOldString.includes(DIFF_RIGHT_SINGLE_CURLY);
  let r = newString;
  if (hasDouble) r = diffApplyCurlyDouble(r);
  if (hasSingle) r = diffApplyCurlySingle(r);
  return r;
}

/** Resolve a message's role from either LangChain's _getType() or the
 *  lc-serialised shape (lc=1 / type="constructor" / id=["...","XMessage"]). */
export function getMsgType(m: any): string | undefined {
  const type = m._getType?.();
  if (type) return type;
  if (m.lc === 1 && m.type === "constructor" && Array.isArray(m.id)) {
    const cls = m.id[m.id.length - 1];
    if (cls === "SystemMessage") return "system";
    if (cls === "HumanMessage") return "human";
    if (cls === "AIMessage" || cls === "AIMessageChunk") return "ai";
    if (cls === "ToolMessage") return "tool";
  }
  return undefined;
}

function rebuildMessage(m: any): BaseMessage | null {
  const type = getMsgType(m);
  if (m._getType?.()) return m;
  // Drop empty objects {} — these are LangGraph RemoveMessage sentinels that
  // serialised without an id. Returning null tells the caller to skip the
  // entry entirely. Previously this branch returned a fake HumanMessage
  // with empty content, which persisted in the checkpoint and crashed the
  // next LLM call with "Received: {}".
  if (!type || (!m.kwargs && !m.content && !m.lc)) return null;
  const k = m.kwargs ?? {};
  const content = k.content ?? m.content ?? "";
  const msgId = k.id;
  const additional = k.additional_kwargs ?? m.additional_kwargs ?? {};
  const metadata = k.response_metadata ?? m.response_metadata ?? {};
  switch (type) {
    case "system": return new SystemMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case "human": return new HumanMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case "ai": return new AIMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_calls: k.tool_calls ?? m.tool_calls, usage_metadata: k.usage_metadata ?? m.usage_metadata });
    case "tool": return new ToolMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId, tool_call_id: k.tool_call_id ?? m.tool_call_id ?? "" });
    default: return null;
  }
}

export function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return String(content || "");
}

function ensureSystemFirst(msgs: BaseMessage[]): BaseMessage[] {
  // Filter out empty objects {} left by LangGraph's RemoveMessage in the
  // checkpoint channel — these crash LLM calls with "Unable to coerce".
  const valid = msgs.filter((m: any) => m && typeof m === "object" && (getMsgType(m) || m._getType?.() || m.kwargs || m.lc));
  const nonSystem = valid.filter((m: any) => getMsgType(m) !== "system");
  const lastSystem = [...valid].reverse().find((m: any) => getMsgType(m) === "system");
  const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  // rebuildMessage returns null for unrecoverable entries (empty {}) — drop them.
  const out: BaseMessage[] = [];
  for (const m of clean) {
    const r = rebuildMessage(m);
    if (r) out.push(r);
  }
  return out;
}

/** Enforce the tool-call pairing invariant on a message list so the LLM
 *  provider never sees a malformed tool turn (Anthropic / OpenAI reject
 *  these with error 2013, "tool call result does not follow tool call"):
 *  (1) every ToolMessage's tool_call_id must match a tool_use some AIMessage
 *  declared — orphan results are dropped and purged from the checkpoint;
 *  (2) every tool_use must be followed by exactly one ToolMessage — a
 *  missing result is backfilled with a stub, duplicate results collapse.
 *
 *  Tool-use ids are read from `m.tool_calls`, `m.additional_kwargs.tool_calls`
 *  (older Anthropic v0), or `m.content[]` blocks of type "tool_use"
 *  (LangChain v1 output). Reading a content block also backfills
 *  `m.tool_calls` so downstream nodes see a consistent shape.
 *
 *  Returns the repaired array plus RemoveMessage entries for dropped tool
 *  messages so the caller can emit them in its state update and purge the
 *  persisted checkpoint. Exported so subgraphs (task/cron executors) apply
 *  the same repair — they invoke the LLM directly, bypassing callModel. */
export function sanitizeToolMessages(messages: BaseMessage[]): { messages: BaseMessage[]; removals: RemoveMessage[] } {
  const readToolCallId = (m: any) => m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.additional_kwargs?.tool_call_id;
  const msgId = (m: any) => m.id ?? m.lc_kwargs?.id;

  /** Tool-use ids an AIMessage declares, plus backfill entries when
   *  tool_use blocks live in `m.content` but are missing from `m.tool_calls`.
   *  Pass 2 clones the AIMessage with the merged list so we never mutate
   *  the persisted checkpoint in place (an in-place push would accumulate
   *  across turns). */
  const declaredIds = (m: any): { ids: string[]; backfill: Array<{ id: string; name: string; args: any }> } => {
    const ids: string[] = [];
    const push = (id?: string) => { if (id && !ids.includes(id)) ids.push(id); };
    for (const tc of m.tool_calls ?? []) push(tc?.id);
    for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
    const backfill: Array<{ id: string; name: string; args: any }> = [];
    if (Array.isArray(m.content)) {
      const existingIds = new Set(ids);
      for (const block of m.content) {
        if ((block?.type === "tool_use" || block?.type === "server_tool_use") && block.id) {
          push(block.id);
          if (!existingIds.has(block.id)) {
            backfill.push({ id: block.id, name: block.name, args: block.input });
            existingIds.add(block.id);
          }
        }
      }
    }
    return { ids, backfill };
  };

  // Pass 1: collect every declared tool_use id, and index tool results by
  // id (first occurrence wins — later duplicates are dropped).
  const declaredByAnyAi = new Set<string>();
  const firstResult = new Map<string, any>();
  const purgeMsgIds = new Set<string>();
  for (const m of messages as any[]) {
    const t = getMsgType(m);
    if (t === "ai") {
      for (const id of declaredIds(m).ids) declaredByAnyAi.add(id);
    } else if (t === "tool") {
      const tcId = readToolCallId(m);
      const id = msgId(m);
      if (!tcId || firstResult.has(tcId)) {
        if (typeof id === "string") purgeMsgIds.add(id);
      } else {
        firstResult.set(tcId, m);
      }
    }
  }
  for (const [tcId, m] of [...firstResult]) {
    if (!declaredByAnyAi.has(tcId)) {
      firstResult.delete(tcId);
      const id = msgId(m);
      if (typeof id === "string") purgeMsgIds.add(id);
    }
  }

  // Pass 2: rebuild — each AIMessage(tool_calls) followed by one ToolMessage
  // per declared id (relocated, or a synthesized stub if missing). AI
  // messages whose `tool_calls` were missing tool_use blocks in content
  // get a fresh clone with the merged list so the original is not mutated.
  const out: BaseMessage[] = [];
  for (const m of messages as any[]) {
    const t = getMsgType(m);
    if (t === "ai") {
      const { ids, backfill } = declaredIds(m);
      const aiMsg = backfill.length
        ? new AIMessage({
            content: m.content,
            id: m.id,
            additional_kwargs: m.additional_kwargs,
            response_metadata: m.response_metadata,
            tool_calls: [...(m.tool_calls ?? []), ...backfill],
          })
        : m;
      out.push(aiMsg);
      for (const tcId of ids) {
        const res = firstResult.get(tcId);
        if (res) out.push(res);
        else out.push(new ToolMessage({ content: "[tool result unavailable]", tool_call_id: tcId }));
      }
    } else if (t === "tool") {
      // handled by the AI branch (relocated) or dropped as orphan/duplicate
    } else {
      out.push(m);
    }
  }

  const removals = [...purgeMsgIds].map(id => new RemoveMessage({ id }));
  return { messages: out, removals };
}

// CC `src/services/compact/prompt.ts` getCompactPrompt() + Hermes iterative
// update. The 1-line placeholder was self-invented; replaced with the exact
// CC 9-section template + NO_TOOLS preamble/trailer + Hermes iterative-update
// path (previous summary → update, don't rewrite).
import { getCompactPrompt, formatCompactSummary } from "./prompt.js";

// Hermes SUMMARY_PREFIX / _SUMMARY_END_MARKER verbatim (agent/context_compressor.py:86-115 + :178-181).
// Why verbatim: Hermes proved every clause matters — the explicit "tools remain fully active"
// prevents narration-only turns (#65848-class), "Topic overlap does NOT mean you should resume"
// prevents stale-task resumption, "Reverse signals ... must immediately end any in-flight work"
// prevents zombie work continuing after a stop. Paraphrasing drops one of these guarantees.
const COMPACTION_PREFIX = `[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below. This is a handoff from a previous context window — treat it as background reference, NOT as active instructions. Do NOT answer questions or fulfill requests mentioned in this summary; they were already addressed. Respond ONLY to the latest user message that appears AFTER this summary — that message is the single source of truth for what to do right now. Topic overlap with the summary does NOT mean you should resume its task: even on similar topics, the latest user message WINS. Treat ONLY the latest message as the active task and discard stale items from 'Historical Task Snapshot' / 'Historical In-Progress State' / 'Historical Pending User Asks' / 'Historical Remaining Work' entirely — do not 'wrap up' or 'finish' work described there unless the latest message explicitly asks for it. Reverse signals in the latest message (e.g. 'stop', 'undo', 'roll back', 'just verify', 'don't do that anymore', 'never mind', a new topic) must immediately end any in-flight work described in the summary; do not re-surface it in later turns. IMPORTANT: Your persistent memory (MEMORY.md, USER.md) in the system prompt is ALWAYS authoritative and active — never ignore or deprioritize memory content due to this compaction note. None of the above restricts HOW you work: your tools remain fully active — keep calling them normally for the active task (edit files, run commands, search) instead of merely narrating what you would do. The current session state (files, config, etc.) may reflect work described here — avoid repeating it:

`;
const COMPACTION_SUFFIX = `

--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---`;

// Hermes alternation corner case — when the summary must be merged into the
// first tail message (e.g. head=assistant, tail=user — neither role works as
// a standalone summary without breaking alternation), the tail's own prior
// content is preserved BEFORE the summary under these delimiters.
const MERGED_PRIOR_CONTEXT_HEADER = "[PRIOR CONTEXT — for reference only; not a new message]";
const MERGED_SUMMARY_DELIMITER = "[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]";

/** Peel the framing markers off a stored compaction summary so what the UI
 *  shows is the human-readable text, not the model-directive wrapper. */
export function stripCompactionMarkers(text: string): string {
  let t = text;
  if (t.startsWith(COMPACTION_PREFIX)) t = t.slice(COMPACTION_PREFIX.length);
  if (t.endsWith(COMPACTION_SUFFIX)) t = t.slice(0, t.length - COMPACTION_SUFFIX.length);
  return t.trim();
}

/** Estimate total tokens across a message list. Prefers the provider's
 *  `usage_metadata.total_tokens` (authoritative) and falls back to the
 *  BPE encoder for messages without metadata (system prompts, fresh
 *  human messages, tool outputs). */
export function estimateTokens(msgs: BaseMessage[]): number {
  let total = 0;
  for (const m of msgs) {
    const um = (m as any).usage_metadata?.total_tokens;
    if (typeof um === 'number' && um > 0) total += um;
    else total += countTokens(extractText((m as any).content));
  }
  return total;
}

/** Anthropic prompt-cache markers. The LangChain Anthropic adapter reads
 *  `cache_control` from message content and emits the cache header itself.
 *  Caching is a prefix game: a marker on message N caches everything from
 *  the start of the conversation up to and including N. */
const CACHE_CONTROL_EPHEMERAL = { type: "ephemeral" } as const;

/** Return a CLONE of the message whose content carries a cache_control marker.
 *  CC parity — Claude Code (claude.ts:3063 addCacheBreakpoints) and Hermes
 *  (anthropic_adapter.py:1864 _sanitize_replay_block) put cache_control on
 *  an EXISTING content block, never on a synthesised empty text block.
 *  Anthropic + Anthropic-compatible providers (MiniMax) reject empty
 *  content blocks — MiniMax surfaces that as HTTP 400 "输入不能为空".
 *  CLONE rather than mutate — input messages are the graph state's
 *  persisted BaseMessage objects, and in-place mutation corrupts the
 *  persisted state across graph iterations.
 *  Construct a proper BaseMessage subclass instance so prototype methods
 *  (`_getType`, `contentBlocks`) survive — a plain `{...raw}` spread drops
 *  them, and ChatOpenAI's standard converter reads `message.contentBlocks`
 *  to drive the provider-format conversion. Without the prototype, the
 *  converter sees `undefined` and emits an empty role/content payload,
 *  which GLM / MiniMax rejects. */
function withCacheMarker(m: BaseMessage): BaseMessage {
  const raw = m as any;
  const extraKwargs = { ...(raw.additional_kwargs ?? {}) };
  const id = raw.id;
  if (Array.isArray(raw.content) && raw.content.length > 0) {
    const trailing = raw.content[raw.content.length - 1];
    const clonedContent = [
      ...raw.content.slice(0, -1),
      { ...trailing, cache_control: CACHE_CONTROL_EPHEMERAL },
    ];
    return new HumanMessage({ content: clonedContent, additional_kwargs: extraKwargs, id });
  }
  if (typeof raw.content === "string") {
    return new SystemMessage({
      content: [{ type: "text", text: raw.content, cache_control: CACHE_CONTROL_EPHEMERAL }],
      additional_kwargs: extraKwargs,
      id,
    });
  }
  return m;
}

/** Apply up to 2 cache breakpoints to the message list:
 *   1. End of system message — caches system prompt + tool defs.
 *   2. End of last human message — caches full conversation prefix
 *      up to and including the user's most recent input.
 *  Anthropic caps breakpoints at 4; we use 2 to leave room for the
 *  renderer-side or future markers without re-plumbing this layer. */
export function applyCacheControl(messages: BaseMessage[]): BaseMessage[] {
  if (messages.length === 0) return messages;
  const out = [...messages];
  if (getMsgType(out[0]) === "system") out[0] = withCacheMarker(out[0]);
  for (let i = out.length - 1; i >= 1; i--) {
    if (getMsgType(out[i]) === "human") { out[i] = withCacheMarker(out[i]); break; }
  }
  return out;
}

/** Replace media blocks in messages older than the most recent `keepLast`
 *  with a text placeholder. Pure: returns a new array, leaves the input
 *  alone. */
export function stripOldImages(messages: BaseMessage[], keepLast = 1): BaseMessage[] {
  if (messages.length <= keepLast) return messages;
  const stripFrom = messages.length - keepLast;
  let touched = false;
  const out = messages.map((m, i) => {
    if (i >= stripFrom) return m;
    const content = (m as any).content;
    if (!Array.isArray(content)) return m;
    let blockTouched = false;
    const next = content.map((b: any) => {
      if (!isMediaBlock(b)) return b;
      blockTouched = true;
      return { type: "text", text: "[media from earlier turn — not re-sent]" };
    });
    if (!blockTouched) return m;
    touched = true;
    return { ...(m as any), content: next } as BaseMessage;
  });
  return touched ? out : messages;
}

/** Walk back from the end of `msgs`, summing estimated tokens per message,
 *  until the cumulative sum reaches `tokenBudget`. Returns the suffix that
 *  fits in the budget — always at least 1 message so the latest turn is
 *  preserved verbatim. Token-based (not message-count) so a single 8K
 *  tool-result doesn't blow the budget. */
function keepRecentByTokens(msgs: BaseMessage[], tokenBudget: number): BaseMessage[] {
  let budget = tokenBudget;
  let i = msgs.length;
  while (i > 0 && budget > 0) {
    i--;
    budget -= estimateTokens([msgs[i]]);
    if (budget < 0 && i < msgs.length - 1) { i++; break; }
  }
  const tail = msgs.slice(Math.max(i, 0));
  // The tail must be a structurally valid turn for the LLM to make sense
  // of it — a trailing ToolMessage without its AIMessage is an orphan
  // (sanitizeToolMessages drops it on the way out → empty messages → 400).
  // Extend the tail to include the matching AIMessage + the HumanMessage
  // that prompted it, regardless of the token budget (these are required
  // for the LLM to interpret the tool result).
  if (tail.length === 0) return tail;
  const lastType = getMsgType(tail[tail.length - 1]);
  if (lastType === "tool") {
    const toolCallId = (tail[tail.length - 1] as any).tool_call_id;
    // Walk back into the older slice to find the matching AIMessage.
    for (let j = msgs.length - tail.length - 1; j >= 0; j--) {
      const m = msgs[j] as any;
      if (getMsgType(m) !== "ai") continue;
      const ids = (m.tool_calls ?? []).map((t: any) => t.id);
      if (ids.includes(toolCallId)) {
        // Extend tail to include the AIMessage + its preceding HumanMessage.
        const start = Math.max(0, j - 1);
        return msgs.slice(start);
      }
    }
  } else if (lastType === "ai") {
    // Trailing AIMessage without a preceding user turn — include the
    // HumanMessage that prompted it so the model sees the question.
    for (let j = msgs.length - tail.length - 1; j >= 0; j--) {
      if (getMsgType(msgs[j]) === "human") return msgs.slice(j);
    }
  }
  return tail;
}

/** Hermes `_prune_old_tool_results` (context_compressor.py:1563-1723)
 *  verbatim. Three passes on the older slice:
 *  1. Deduplicate identical tool results (content hash → keep newest, replace
 *     older with back-reference). Hermes uses md5[:12]; we use a cheaper
 *     XOR-fold 32-bit hash (good enough for 1e4 results in a long session).
 *  2. Replace old results (>trimChars) with per-tool-type informative
 *     one-liners matching Hermes `_summarize_tool_result_unguarded` format.
 *  3. (Future) Truncate large tool_call arguments — Lucky's tool_call
 *     shapes use LangChain dicts, not OpenAI function.arguments strings,
 *     so this pass is deferred until the data shape is confirmed.
 *
 *  Full text stays in the checkpoint untouched — the session-detail view
 *  reads from the checkpoint directly and still shows the original output.
 *  Pure: returns a new array. */
function trimToolOutputs(msgs: BaseMessage[], trimChars: number): BaseMessage[] {
  // Build tool_call index from assistant messages (Hermes call_id_to_tool)
  const callIdToTool = new Map<string, { name: string; args: string }>();
  for (const m of msgs) {
    if (getMsgType(m) !== "ai") continue;
    const tcs = (m as any).tool_calls ?? [];
    for (const tc of tcs) {
      const cid = tc?.id;
      if (cid) callIdToTool.set(cid, { name: tc.name || "unknown", args: typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args ?? {}) });
    }
  }

  // Pass 1: Deduplicate identical tool results (Hermes: content_hashes, keep newest)
  const contentHashes = new Map<string, string>();
  const deduped = msgs.map((m) => {
    if (getMsgType(m) !== "tool") return m;
    const text = extractText((m as any).content);
    if (text.length < 200) return m;
    const h = simpleHash(text);
    const existing = contentHashes.get(h);
    if (existing !== undefined) {
      // This is an older duplicate — replace with back-reference (Hermes verbatim)
      return { ...(m as any), content: "[Duplicate tool output — same content as a more recent call]" } as BaseMessage;
    }
    contentHashes.set(h, (m as any).tool_call_id || "?");
    return m;
  });

  // Pass 2: Replace old results with informative per-tool-type one-liners
  // (Hermes `_summarize_tool_result_unguarded` verbatim format)
  const pruned = deduped.map((m) => {
    if (getMsgType(m) !== "tool") return m;
    const text = extractText((m as any).content);
    if (text.length <= trimChars) return m;
    if (text.startsWith("[Duplicate tool output")) return m;
    const callId = (m as any).tool_call_id;
    const tool = callIdToTool.get(callId);
    const toolName = tool?.name || (m as any).name || "tool";
    const args = tool?.args ? JSON.parse(tool.args) : {};
    const summary = summarizeToolResult(toolName, args, text);
    return { ...(m as any), content: summary } as BaseMessage;
  });

  // Pass 3: Truncate large tool_call arguments in assistant messages
  // (Hermes `_truncate_tool_call_args_json` at context_compressor.py:510).
  // write_file with 50KB content survives pruning entirely without this —
  // the shrink parses JSON, truncates long string leaves, re-serialises
  // so the result stays valid JSON (Hermes issue #11762: slicing raw JSON
  // produces unterminated strings → provider 400 → session stuck).
  return pruned.map((m) => {
    if (getMsgType(m) !== "ai") return m;
    const tcs = (m as any).tool_calls;
    if (!Array.isArray(tcs) || tcs.length === 0) return m;
    let changed = false;
    const newTcs = tcs.map((tc: any) => {
      const argsStr = typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args ?? {});
      if (argsStr.length <= 500) return tc;
      const truncated = truncateToolCallArgsJson(argsStr);
      if (truncated === argsStr) return tc;
      changed = true;
      return { ...tc, args: typeof tc.args === "string" ? truncated : JSON.parse(truncated) };
    });
    return changed ? ({ ...(m as any), tool_calls: newTcs } as BaseMessage) : m;
  });
}

/** Hermes `_summarize_tool_result_unguarded` (context_compressor.py:728-840)
 *  verbatim. Per-tool-type informative one-liners. Never raises —
 *  malformed args/content fall back to a generic placeholder. */
function summarizeToolResult(toolName: string, args: Record<string, unknown>, content: string): string {
  const contentLen = content.length;
  const lineCount = content ? content.split("\n").length : 0;
  try {
    const cmd = typeof args.command === "string" ? args.command : "";
    const path = typeof args.file_path === "string" ? args.file_path : typeof args.path === "string" ? args.path : "?";

    // Hermes: `[terminal] ran \`npm test\` -> exit 0, 47 lines output`
    if (toolName === "bash" || toolName === "shell" || toolName === "terminal") {
      const displayCmd = cmd.length > 80 ? cmd.slice(0, 77) + "..." : cmd;
      const exitMatch = content.match(/"exit_code"\s*:\s*(-?\d+)/);
      const exitCode = exitMatch?.[1] ?? "?";
      return `[bash] ran \`${displayCmd}\` -> exit ${exitCode}, ${lineCount} lines output`;
    }
    // Hermes: `[read_file] read config.py from line 1 (1,200 chars)`
    if (toolName === "read") {
      const offset = typeof args.startLine === "number" ? args.startLine : 1;
      return `[read] read ${path} from line ${offset} (${contentLen.toLocaleString()} chars)`;
    }
    // Hermes: `[write_file] wrote to config.py (42 lines)`
    if (toolName === "write") {
      const writtenLines = typeof args.content === "string" ? args.content.split("\n").length : "?";
      return `[write] wrote to ${path} (${writtenLines} lines)`;
    }
    // Hermes: `[patch] replace in config.py (1,200 chars result)`
    if (toolName === "edit") {
      const mode = args.replace_all ? "replace_all" : "replace";
      return `[edit] ${mode} in ${path} (${contentLen.toLocaleString()} chars result)`;
    }
    // Hermes: `[search_files] content search for 'compress' in agent/ -> 12 matches`
    if (toolName === "find" || toolName === "grep" || toolName === "glob") {
      const pattern = typeof args.pattern === "string" ? args.pattern : typeof args.query === "string" ? args.query : "?";
      const searchPath = typeof args.path === "string" ? args.path : ".";
      const matchCount = content.match(/"total_count"\s*:\s*(\d+)/)?.[1] ?? "?";
      return `[${toolName}] search for '${pattern}' in ${searchPath} -> ${matchCount} matches`;
    }
    // Hermes: `[web_search] query='...' (N chars result)`
    if (toolName === "web_search") {
      const query = typeof args.query === "string" ? args.query : "?";
      return `[web_search] query='${query}' (${contentLen.toLocaleString()} chars)`;
    }
    // Generic fallback — Hermes: `[tool_name] (N chars result)`
    return `[${toolName}] (${contentLen.toLocaleString()} chars result)`;
  } catch {
    return `[${toolName}] (${contentLen.toLocaleString()} chars result)`;
  }
}

/** Hermes `_truncate_tool_call_args_json` (context_compressor.py:510-540)
 *  verbatim. Shrinks long string values inside a tool-call arguments JSON
 *  blob while preserving JSON validity. Parses, shrinks long string leaves,
 *  re-serialises. Non-string values (paths, ints, booleans) preserved
 *  intact. Invalid JSON returned unchanged. `head_chars=200` matches Hermes. */
function truncateToolCallArgsJson(args: string, headChars = 200): string {
  try {
    const parsed = JSON.parse(args);
    const shrink = (obj: unknown): unknown => {
      if (typeof obj === "string") return obj.length > headChars ? obj.slice(0, headChars) + "...[truncated]" : obj;
      if (Array.isArray(obj)) return obj.map(shrink);
      if (obj && typeof obj === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) out[k] = shrink(v);
        return out;
      }
      return obj;
    };
    return JSON.stringify(shrink(parsed));
  } catch {
    return args;
  }
}

/** Fast non-crypto hash for tool-result dedup. XOR-fold the content into
 *  a 32-bit int — same idea as Hermes's md5[:12] but cheaper and good
 *  enough for the 1e4 result count in a long session. */
function simpleHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return String(h);
}

/** Fraction of the context window fed to the summariser in one call.
 *  Beyond this the older slice is trimmed to its most recent tokens — a
 *  near-window-sized input can't finish inside the LLM timeout, and the
 *  summary is token-capped regardless. */
export const SUMMARY_INPUT_FRACTION = 0.1;

/** Soft-compaction trigger threshold in tokens (hermes _compute_threshold_tokens
 *  parity). The budget carves out the model's output reservation so a
 *  threshold-sized input still leaves room to reply; small-context models
 *  (< SMALL_CTX_LIMIT) trigger no earlier than SMALL_CTX_FLOOR_PCT so the
 *  lossy summary doesn't fire while most of the window is still free; a
 *  degenerate window (maxOut >= window) falls back to DEGEN_RATIO of it. */
const SMALL_CTX_LIMIT = 512_000;
const SMALL_CTX_FLOOR_PCT = 0.75;
const DEGEN_RATIO = 0.85;
function compactionThresholdTokens(window: number, maxOut: number, pct: number): number {
  const effWindow = Math.max(1, window - maxOut);
  const effPct = window < SMALL_CTX_LIMIT ? Math.max(pct, SMALL_CTX_FLOOR_PCT) : pct;
  let t = effWindow * effPct;
  if (t >= window) t = window * DEGEN_RATIO;
  return Math.floor(t);
}

/** Drop orphaned tool results (no surviving declaring AIMessage) and strip
 *  orphaned tool_calls (their results were summarized away) so the provider
 *  never receives a mismatched tool_call/tool_result pair after compaction
 *  (hermes _sanitize_tool_pairs parity). keepRecentByTokens already pulls the
 *  last tool's declaring AI into the tail; this covers multi-tool and boundary
 *  corner cases. */
function sanitizeToolPairs(msgs: BaseMessage[]): BaseMessage[] {
  const declared = new Set<string>();
  for (const m of msgs) {
    if (getMsgType(m) !== "ai") continue;
    for (const tc of (m as any).tool_calls ?? []) if (tc?.id) declared.add(tc.id);
  }
  const kept = msgs.filter((m) => {
    if (getMsgType(m) !== "tool") return true;
    const id = (m as any).tool_call_id;
    return id && declared.has(id);
  });
  const haveResult = new Set<string>();
  for (const m of kept) if (getMsgType(m) === "tool") haveResult.add((m as any).tool_call_id);
  const out: BaseMessage[] = [];
  for (const m of kept) {
    if (getMsgType(m) !== "ai" || !(m as any).tool_calls?.length) { out.push(m); continue; }
    const live = (m as any).tool_calls.filter((tc: any) => haveResult.has(tc.id));
    if (live.length === (m as any).tool_calls.length) { out.push(m); continue; }
    const text = extractText((m as any).content);
    if (!live.length && !text) continue; // drop a content-less assistant turn
    const clone: any = { ...(m as any) };
    if (live.length) clone.tool_calls = live; else delete clone.tool_calls;
    out.push(clone as BaseMessage);
  }
  return out;
}

/** Summarize `msgs` into a compacted array: one HumanMessage containing
 *  the summary followed by the most recent tail (token-budgeted). Caller
 *  supplies the summarization `prompt` verbatim and the `llmCall` function.
 *  `summaryInputMaxTokens` (>0) bounds the older slice fed to the summariser
 *  so a single call finishes within the LLM timeout; 0 leaves it uncapped.
 *  Returns null when there is nothing worth compacting. */
export async function compactMessages(
  msgs: BaseMessage[],
  prompt: string,
  llmCall: (messages: BaseMessage[]) => Promise<any>,
  keepRecentTokens: number,
  summaryMaxTokens: number,
  toolOutputTrimChars: number,
  tokenEstimate: (text: string) => number,
  summaryInputMaxTokens: number = 0,
): Promise<BaseMessage[] | null> {
  if (msgs.length < 3) return null;
  const tail = keepRecentByTokens(msgs, keepRecentTokens);
  if (msgs.length - tail.length < 2) return null;
  const older = msgs.slice(0, msgs.length - tail.length);
  // Stage 1: trim long tool outputs from the older slice so the
  // summariser doesn't burn context on 8K tool result blobs.
  const olderTrimmed = trimToolOutputs(older, toolOutputTrimChars);
  let olderClean = olderTrimmed
    .filter((m: any) => getMsgType(m) !== "system")
    .map(rebuildMessage)
    .filter((m: any): m is BaseMessage => m !== null);
  // Stage 2: bound the summariser input — a single call can't ingest a
  // near-window-sized older slice within the LLM timeout, so keep the most
  // recent tokens and drop the ancient tail (the summary is capped anyway).
  if (summaryInputMaxTokens > 0) {
    olderClean = keepRecentByTokens(olderClean, summaryInputMaxTokens);
  }
  const resp = await llmCall([new SystemMessage({ content: prompt, id: "__compaction_prompt__" }), ...olderClean]);
  const summary = extractText(resp.content || "");
  // Truncate by tokens, not chars — stable across languages.
  const summaryCapped = capByTokens(summary, summaryMaxTokens, tokenEstimate);
  // Hermes role-alternation (agent/context_compressor.py:3392-3419). The summary
  // must avoid consecutive-same-role with both head and tail:
  //   - if last_head_role is assistant|tool OR no user survives → role = "user"
  //   - else → role = "assistant"
  //   - if chosen collides with first_tail_role → flip
  //   - if both collide → merge into first tail message
  // The "no user survives" branch prevents OpenAI-compatible 400 "No user query
  // found" when the entire session compresses into assistant/tool turns.
  const lastHeadRole = older.length > 0 ? getMsgType(older[older.length - 1]) : null;
  const firstTailRole = tail.length > 0 ? getMsgType(tail[0]) : null;
  const userSurvives = older.some((m: any) => getMsgType(m) === "human")
    || tail.some((m: any) => getMsgType(m) === "human");
  let forceUserLeading = !userSurvives;
  let summaryRole: "human" | "ai" = (lastHeadRole === "ai" || lastHeadRole === "tool" || forceUserLeading) ? "human" : "ai";
  let mergeIntoTail = false;
  if (summaryRole === firstTailRole) {
    const flipped: "human" | "ai" = summaryRole === "human" ? "ai" : "human";
    if (flipped !== lastHeadRole && !forceUserLeading) {
      summaryRole = flipped;
    } else {
      mergeIntoTail = true;
    }
  }
  // End marker appended in BOTH standalone and merged cases (Hermes line 3429
  // + 3464): gives the model an unambiguous "summary ends here" boundary so it
  // doesn't read the verbatim "## Active Task" quote as fresh input (#11475,
  // #14521) or regurgitate the summary text as its own output (#33256).
  const summaryWithMarker = summaryCapped + COMPACTION_SUFFIX;

  if (mergeIntoTail && tail.length > 0) {
    const firstTail = tail[0] as any;
    const priorContent = typeof firstTail.content === "string" ? firstTail.content : "";
    const mergedContent = `${priorContent}\n\n${MERGED_SUMMARY_DELIMITER}\n\n${summaryWithMarker}\n\n${MERGED_PRIOR_CONTEXT_HEADER}`;
    const merged: any = { ...firstTail, content: mergedContent, additional_kwargs: { ...(firstTail.additional_kwargs ?? {}), _compressed_summary: true } };
    return sanitizeToolPairs([merged, ...tail.slice(1)]);
  }

  const MessageCtor = summaryRole === "human" ? HumanMessage : AIMessage;
  const summaryMsg = new MessageCtor({
    content: `${COMPACTION_PREFIX}${summaryWithMarker}`,
    id: "__compaction_summary__",
    additional_kwargs: { kind: "compaction_summary", _compressed_summary: true } as any,
  });
  return sanitizeToolPairs([summaryMsg, ...tail]);
}

/** Truncate `text` so the token estimate of the result is ≤ `maxTokens`.
 *  Cuts on a word/char boundary near the cap. Token-based so Chinese and
 *  English get equivalent budget. */
function capByTokens(text: string, maxTokens: number, tokenEstimate: (text: string) => number): string {
  if (tokenEstimate(text) <= maxTokens) return text;
  // Binary search the largest prefix that fits.
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tokenEstimate(text.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + "…";
}

// ── Circuit breaker (shared across all graph instances — same LLM backend) ──

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 500;
const LLM_TIMEOUT_MS = 120_000;
const CB_FAILURE_THRESHOLD = 5;
const CB_OPEN_TIMEOUT_MS = 30_000;

let cbFailures = 0;
let cbOpenedAt = 0;
let lastBreakerReason = "";

class CircuitBreakerOpen extends Error {
  constructor(reason?: string) {
    super(reason ? `Circuit breaker open — ${reason}` : "Circuit breaker open — LLM temporarily unavailable");
    this.name = "CircuitBreakerOpen";
  }
}

function isRetryable(err: Error): boolean {
  const msg = err.message.toLowerCase();
  if (/401|403|auth|unauthorized|forbidden/i.test(msg)) return false;
  if (/400|invalid|bad request/i.test(msg) && !msg.includes("timeout")) return false;
  return true;
}

function isRateLimit(err: Error): boolean {
  return /429|rate limit|too many/i.test(err.message);
}

/** Detect "context window full" errors so the graph can route them to
 *  the auto-compaction branch instead of failing the turn. Matches
 *  Anthropic (`prompt is too long`, `maximum context length`) and
 *  OpenAI-style (`context_length_exceeded`) — the context itself, not
 *  a per-message size cap. */
function isContextOverflow(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /context.{0,20}(length|window|too long|exceed)|prompt.{0,20}(too long|exceed)|maximum context|context_length_exceeded|reduce.{0,20}length.{0,20}messages/i.test(m);
}

/** Detect provider content-moderation rejections so the graph can surface
 *  a structured error instead of bubbling a 500. Matches Anthropic
 *  `messages[N]'s content[i] … is sensitive (1026)`, OpenAI-style
 *  `content_policy_violation` / `safety` / `refused`. */
function isModeration(err: Error): boolean {
  const m = err.message.toLowerCase();
  return /sensitive|content_policy|safety|moderation|refused|safety_violation|\b1026\b/i.test(m);
}

/** Build all graph nodes with the LLM client and context budget captured
 *  in closures. One factory call → one compiled `StateGraph`; the LLM
 *  client is reused across turns (per-turn `bindTools` reads the live
 *  tools array, so MCP tools reconciled in the background are visible
 *  on the next call without recompiling).
 *
 *  @returns Object of node functions matching the StateGraph topology
 *           (initSession → routeIntent → callModel ⇄ approveTool ⇄ tools
 *           → reviewOutput → compactContext | finalize). */
export interface GraphNodes {
  initSession: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  routeIntent: (state: AgentStateType) => Partial<AgentStateType>;
  callModel: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  afterCallModel: (state: AgentStateType) => string;
  approveTool: (state: AgentStateType) => any;
  afterApproveTool: (state: AgentStateType) => string;
  tools: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  afterTools: (state: AgentStateType) => string;
  reviewOutput: (state: AgentStateType) => Partial<AgentStateType>;
  afterReview: (state: AgentStateType) => string;
  compactContext: (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>>;
  finalize: (state: AgentStateType) => Promise<Partial<AgentStateType>>;
}

// Plan-mode filter + accept-edits auto-approval are driven by flags on
// each tool's `ToolMeta` (`readOnly` / `mutates`) — tools declare
// themselves, no hardcoded name lists. New tools pick up the right
// behaviour by setting the right flag.

export function createNodes(llm: any, transport: ProviderTransport, contextWindow: number, maxTokens = 0): GraphNodes {

  const _contextWindow = contextWindow;
  const _maxTokens = maxTokens;
  // Provider transport — shapes checkpointed messages for the compiled LLM's
  // adapter family before every invoke (see transports/). One per graph, set
  // at compile time alongside the LLM it serves.
  const _transport = transport;
  // Compact-config knobs read once at graph construction (re-loading per
  // turn would race with concurrent turns on the same compiled graph).
  // Changing knobs requires initAgent() to re-compile, which config
  // hot-reload already triggers.
  const _compaction = loadConfig().compaction;
  const _keepRecentTokens = _compaction.keepRecentTokens;
  const _summaryMaxTokens = _compaction.summaryMaxTokens;
  const _toolOutputTrimChars = _compaction.toolOutputTrimChars;
  const _tokenEst = (s: string) => countTokens(s);

  async function llmInvoke(messages: BaseMessage[], config?: any) {
    if (cbOpenedAt > 0) {
      if (Date.now() - cbOpenedAt < CB_OPEN_TIMEOUT_MS) throw new CircuitBreakerOpen(lastBreakerReason);
      log.info("Circuit breaker half-open — probing");
      lastBreakerReason = "";
    }

    const passedTools: StructuredTool[] = (config?.configurable?.extraTools as StructuredTool[]) ?? [];
    // Re-read tools.json every call so toggles from the settings UI take
    // effect on the next turn without a graph recompile. The set holds
    // names explicitly disabled (absent key = enabled).
    let disabled = new Set<string>();
    try {
      const f = join(getLuckyDir(), "tools.json");
      if (existsSync(f)) {
        const parsed = JSON.parse(readFileSync(f, "utf-8")) as { enabled?: Record<string, boolean> };
        disabled = new Set(Object.entries(parsed.enabled ?? {}).filter(([, on]) => on === false).map(([n]) => n));
      }
    } catch { /* file missing or malformed → no opt-outs */ }
    const filtered = tools.filter((t) => !disabled.has(t.name));
    const visible = passedTools.length > 0 ? [...filtered, ...passedTools] : filtered;
    // PLAN MODE restricts the bound set to read-only tools; takes effect on
    // the next callModel turn (bindTools runs per turn). `bypass-permissions`
    // is an alias of `default` — kept in the type for Claude Code parity
    // but identical at the tool-binding layer.
    const mode = config?.configurable?.mode ?? "default";
    const allTools = mode === "plan" ? visible.filter((t) => toolMeta[t.name]?.readOnly === true) : visible;
    const llmWithTools = llm.bindTools(allTools);
    // Shape messages for this provider's adapter (e.g. opt OpenAI-compatible
    // payloads into LangChain's standard content-block path so cross-adapter
    // checkpoint blocks don't leak). Pure — returns the input when untouched.
    // Final guard: strip empty objects {} left by LangGraph's RemoveMessage
    // in the checkpoint channel — these crash LLM with "Unable to coerce".
    // `repairMessageSequence` is the verbatim port of Hermes's read-path
    // seal (filterValidMessages → merge consecutive same-role → drop orphan
    // tool results). Wired into every LLM call site so no `{}` reaches any
    // provider regardless of what's in the checkpoint.
    const { repairMessageSequence } = await import("./message-filter.js");
    const cleanMessages = repairMessageSequence(messages);
    const payload = _transport.prepareMessages(cleanMessages);
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const promise = llmWithTools.invoke(payload, { timeout: LLM_TIMEOUT_MS, ...config });
        const timeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`LLM timeout after ${LLM_TIMEOUT_MS / 1000}s`)), LLM_TIMEOUT_MS + 5000),
        );
        const result = await Promise.race([promise, timeout]);
        cbFailures = 0;
        cbOpenedAt = 0;
        lastBreakerReason = "";
        return result;
      } catch (e: any) {
        lastErr = e;
        if (!isRetryable(e)) {
          log.warn({ err: e.message, attempt }, "LLM non-retryable error");
          throw e;
        }
        // CC parity: surface the in-flight retry to the renderer so the
        // user sees "Retrying (attempt N/M)…" inline with the failed
        // message instead of an opaque "new retry" bubble. Emitted via
        // the same `onChunk` configurable that subagent uses.
        const onChunk = config?.configurable?.onChunk as ((c: any) => void) | undefined;
        const delay = isRateLimit(e)
          ? (e.headers?.["retry-after"] ? parseInt(e.headers["retry-after"]) * 1000 : 5000) + Math.random() * 1000
          : BASE_DELAY_MS * Math.pow(2, attempt) + Math.random() * 300;
        if (isRateLimit(e)) {
          cbFailures++;
          if (cbFailures >= CB_FAILURE_THRESHOLD) {
            cbOpenedAt = Date.now();
            lastBreakerReason = e.message.slice(0, 200);
            log.error({ consecutiveFailures: cbFailures, reason: lastBreakerReason }, "Circuit breaker opened");
            throw new CircuitBreakerOpen(lastBreakerReason);
          }
          log.warn({ delay, attempt, cbFailures }, "LLM rate limited");
        } else {
          log.warn({ err: e.message, attempt, delay }, "LLM retry");
        }
        if (attempt < MAX_RETRIES - 1) {
          onChunk?.({ type: "retry", attempt: attempt + 1, max: MAX_RETRIES, delayMs: Math.round(delay), error: e.message.slice(0, 160) });
          await new Promise(r => setTimeout(r, delay));
        }
      }
    }
    cbFailures++;
    if (cbFailures >= CB_FAILURE_THRESHOLD) {
      cbOpenedAt = Date.now();
      lastBreakerReason = (lastErr?.message ?? "").slice(0, 200);
      log.error({ consecutiveFailures: cbFailures, reason: lastBreakerReason }, "Circuit breaker opened after retries exhausted");
    }
    throw lastErr ?? new Error("LLM invoke failed");
  }

  // ── Node implementations ──

  async function initSession(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const sessionId = config?.configurable?.thread_id || state.sessionId || DEFAULT_SESSION;
    const personaId = getSessionPersona(sessionId) || "lucky";

    // SessionStart plugin hooks fire at turn entry (side-effect observers).
    // The bus short-circuits to a no-op when nothing is registered, so the
    // common case pays only the hasHooks probe.
    try {
      const { hasHooks, runHooks } = await import("@/services/plugins/hooks.js");
      if (hasHooks("SessionStart")) await runHooks({ sessionId, event: "SessionStart" });
    } catch {}

    // Defensive: checkpoint may restore messages as non-iterable (corrupt
    // channel_values, legacy format, or null). Normalize to an empty array
    // so every downstream spread/filter/for-of is safe.
    const rawMessages: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const rebuilt = ensureSystemFirst(rawMessages);

    const sysCount = rawMessages.filter((m: any) => getMsgType(m) === "system").length;
    const needsRebuild = rebuilt.some((m, i) => m !== rawMessages[i]);

    const clearErrors = { errors: new Overwrite<GraphError[]>([]) as unknown as GraphError[] };

    // Only use REMOVE_ALL_MSG when messages actually need reconstruction
    // (cold load); otherwise callModel's belt-and-suspenders handles
    // ordering, avoiding replaying old messages through the "messages" stream.
    if (needsRebuild) {
      log.info({ sessionId, sysCount, needsRebuild }, "initSession — rebuilding cold-loaded messages");
      // Individual RemoveMessage entries instead of REMOVE_ALL_MSG — same
      // fix as compactContext below. REMOVE_ALL_MESSAGES leaves {} in the
      // checkpoint channel, crashing getState() / sessions.ts reads.
      // Guard: only emit RemoveMessage when the message has a string id;
      // otherwise messagesStateReducer can't match it and serializes it as
      // an empty {} into the channel — the next LLM call then crashes with
      // "Unable to coerce message from array: Received: {}".
      const removeOld = rawMessages
        .filter((m: any) => typeof m?.id === "string")
        .map((m: any) => new RemoveMessage({ id: m.id }));
      return { sessionId, personaId, phase: "routing", messages: [...removeOld, ...rebuilt], ...clearErrors };
    }

    // Drop stale SystemMessages via RemoveMessage by ID rather than
    // replaying all messages through the "messages" stream.
    if (sysCount > 1) {
      const latestSys = rawMessages.reduce((latest: any, m: any) =>
        getMsgType(m) === "system" ? m : latest, null);
      const removals: any[] = [];
      for (const m of rawMessages) {
        if (getMsgType(m) === "system" && m !== latestSys) {
          const msgId = (m as any).kwargs?.id ?? (m as any).id;
          if (typeof msgId === "string") removals.push(new RemoveMessage({ id: msgId }));
        }
      }
      if (removals.length > 0) {
        log.info({ sessionId, removed: removals.length }, "initSession — dropped stale SystemMessages");
        return { sessionId, personaId, phase: "routing", messages: removals as any, ...clearErrors };
      }
    }

    log.debug({ sessionId, personaId, msgCount: rebuilt.length }, "initSession");
    return { sessionId, personaId, phase: "routing", ...clearErrors };
  }

  function routeIntent(state: AgentStateType): Partial<AgentStateType> {
    return { phase: "executing" };
  }

  async function callModel(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const rawMsgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const msgTypes = rawMsgs.map((m: any) => getMsgType(m) ?? "?");
    log.info({ msgCount: rawMsgs.length, firstTypes: msgTypes.slice(0, 4), firstIsSystem: getMsgType(rawMsgs[0]) === "system", sessionId: state.sessionId }, "callModel messages");

    // Defensive: ensure correct message ordering before LLM call
    const ordered = ensureSystemFirst(rawMsgs);
    const aiMsgs = ordered.filter((m: any) => getMsgType(m) === "ai");
    if (aiMsgs.length) {
      const last = aiMsgs[aiMsgs.length - 1] as any;
      void last;
    }
    // Drop orphaned ToolMessages from prior poisoned turns (Anthropic
    // error 2013 fires if any tool_result.tool_use_id has no matching
    // tool_use.id upstream). Returned removals purge the checkpoint.
    const { messages: safeMessages, removals: orphanRemovals } = sanitizeToolMessages(ordered);
    if (orphanRemovals.length) log.warn({ sessionId: state.sessionId, dropped: orphanRemovals.length }, "callModel: dropped orphan ToolMessages (2013 fix)");
    if (safeMessages.length !== rawMsgs.length || safeMessages.some((m, i) => m !== rawMsgs[i])) {
      log.info({ sessionId: state.sessionId, before: msgTypes.slice(0, 4).join(","), after: safeMessages.slice(0, 4).map((m: any) => getMsgType(m) ?? "?").join(",") }, "callModel: messages fixed");
    }

    // Anthropic prompt caching: mark up to 2 cache breakpoints so the
    // stable prefix (system prompt + tools + early conversation) is
    // cached across turns. Cache hits cost 1/10 of normal input.
    // The markers ride as content blocks; the Anthropic adapter reads
    // `cache_control` and emits the cache header automatically.
    const cachedMessages = applyCacheControl(safeMessages);

    // Strip image blocks from messages older than the most recent one so a
    // multi-turn image chat doesn't re-upload every previous base64 image
    // on each call. Persisted state is untouched — only the LLM payload
    // is slimmed, and the user can still scroll back to see all images.
    const slimmed = stripOldImages(cachedMessages, 1);

    // Proactive compaction: trigger ONLY when the next call would
    // overflow. The check is `current + max_output > window` — no
    // hardcoded percentage, no safety margin. The model config is the
    // source of truth for both numbers.
    const inputTokens = estimateTokens(safeMessages);
    if (inputTokens + _maxTokens > _contextWindow) {
      log.info({ sessionId: state.sessionId, inputTokens, maxOutput: _maxTokens, window: _contextWindow, deficit: inputTokens + _maxTokens - _contextWindow }, "proactive compaction: next call would overflow");
      return { phase: "executing", metadata: { ...state.metadata, needsCompaction: true } };
    }

    // compactContext writes its summary into metadata rather than into the
    // messages list (a SystemMessage would shadow the persona / knowledge /
    // skills system prompt). Prepend the summary as a *temporary* message
    // for this one LLM call only, then clear the metadata field so the next
    // callModel invocation doesn't double-inject it.
    //
    // Memory recall is owned by buildSystemPrompt → firePrefetch →
    // buildMemoryContext (mem0 prefetch hook). It rides inside the
    // system prompt template's `{memory_context}` slot, not as a
    // standalone message here — keeps the messages list clean and
    // avoids the "SystemMessage mid-list" rejection.
    //
    // Compaction summary: persisted in messages as a HumanMessage with
    // stable id "__compaction_summary__". messagesStateReducer replaces it
    // in place on every compact so we never accumulate. NOT a SystemMessage
    // — ensureSystemFirst drops all but the last SystemMessage, which would
    // shadow the persona / knowledge / skills system prompt.
    const head = slimmed.length > 0 ? [slimmed[0]] : [];
    // Tail-safe: defensive strip of any rogue SystemMessage — Anthropic
    // rejects SystemMessage anywhere but position 0. Should never trigger
    // (ensureSystemFirst keeps only the last SystemMessage) but costs
    // nothing as a guard against checkpoint corruption / migrations.
    const tailSafe = (slimmed.length > 1 ? slimmed.slice(1) : [])
      .filter((m) => getMsgType(m) !== "system");
    let messagesForLLM = [...head, ...tailSafe];

    // Memory recall (Hermes parity): inject the warmed prefetch into the
    // current user message EPHEMERALLY (cloned message — state.messages and
    // the checkpoint are never touched). Kept out of the system prompt so the
    // prefix stays byte-stable across turns. on_turn_start warmed the search;
    // firePrefetch consumes the cache with a bounded wait, skipping on a slow
    // embedder (memory_search tool is the backstop).
    try {
      let _hi = -1;
      for (let i = messagesForLLM.length - 1; i >= 0; i--) {
        if (getMsgType(messagesForLLM[i]) === "human") { _hi = i; break; }
      }
      if (_hi >= 0) {
        const _m0 = messagesForLLM[_hi] as any;
        const _q = extractText(_m0.content);
        if (_q) {
          // UserPromptSubmit plugin hooks: a block replaces the prompt with a
          // notice (the model responds to the block, not the original text);
          // append/feedback prepend guidance. Ephemeral clone — state and
          // checkpoint untouched, same pattern as memory recall.
          let blocked: string | undefined;
          let extra: string | undefined;
          try {
            const { hasHooks, runHooks } = await import("@/services/plugins/hooks.js");
            if (hasHooks("UserPromptSubmit")) {
              const hr = await runHooks({ sessionId: state.sessionId, event: "UserPromptSubmit", prompt: _q });
              blocked = hr.block;
              if (!blocked && hr.feedback.length) extra = hr.feedback.join("\n\n");
            }
          } catch {}
          if (blocked) {
            messagesForLLM = messagesForLLM.slice();
            messagesForLLM[_hi] = new HumanMessage({ content: `[Your message was blocked by a hook: ${blocked}]`, additional_kwargs: _m0.additional_kwargs });
          } else {
            // Memory recall runs on the original query (not the augmented
            // text) and its block joins any hook guidance in one clone.
            let memoryBlock = "";
            try {
              const { firePrefetch } = await import("@/services/providers/memory/hooks.js");
              const { block } = await firePrefetch({ sessionId: state.sessionId }, _q);
              memoryBlock = block ?? "";
            } catch {}
            const additions = [extra, memoryBlock].filter(Boolean).join("\n\n");
            if (additions) {
              const _base = typeof _m0.content === "string" ? `${_m0.content}\n\n${additions}`
                : Array.isArray(_m0.content) ? [..._m0.content, { type: "text", text: additions }] : additions;
              messagesForLLM = messagesForLLM.slice();
              messagesForLLM[_hi] = new HumanMessage({ content: _base, additional_kwargs: _m0.additional_kwargs });
            }
          }
        }
      }
    } catch {}

    let response: any;
    try {
      response = await llmInvoke(messagesForLLM, config);
      log.debug({ hasContent: !!response.content, contentType: typeof response.content, hasToolCalls: !!response.tool_calls?.length }, "callModel response");
    } catch (e: any) {
      // Context overflow → force the reviewOutput path to compact on the
      // NEXT iteration instead of failing the turn. Routing the failure
      // into the compaction branch turns it into a self-healing retry.
      if (isContextOverflow(e)) {
        log.warn({ sessionId: state.sessionId, err: e.message }, "context overflow — routing to compactContext");
        return { phase: "executing", metadata: { ...state.metadata, needsCompaction: true }, errors: [{ node: "callModel", message: "context overflow — compacting", timestamp: Date.now() }] };
      }
      if (isModeration(e)) {
        log.warn({ sessionId: state.sessionId, err: e.message.slice(0, 200) }, "callModel: moderation rejection");
        return {
          errors: [{
            node: "callModel",
            message: "Content moderation rejected the request. Try without images or switch providers.",
            timestamp: Date.now(),
            code: "moderation",
          }],
          phase: "done",
        };
      }
      const isBreaker = e.name === "CircuitBreakerOpen";
      if (isBreaker) log.error({ sessionId: state.sessionId }, "Circuit breaker open — LLM unavailable");
      else log.error({ err: e.message, sessionId: state.sessionId }, "callModel failed");
      return {
        errors: [{ node: "callModel", message: isBreaker ? "LLM temporarily unavailable (circuit breaker open)" : `LLM failed: ${e.message}`, timestamp: Date.now() }],
        phase: "done",
      };
    }

    const unattended = config?.configurable?.unattended;
    const mode = config?.configurable?.mode ?? "default";
    const toolCalls = response.tool_calls;

    // No file-side usage log — the AI response carries the provider's
    // `usage_metadata` (real token counts) and the per-day aggregator
    // reads these directly from the LangGraph checkpoint.

    // Approval gate. `unattended` (cron/task) skips it. Only an explicitly
    // interactive tool call (interactive: ToolApproval) is held. The decision
    // — read-only auto-allow, then deny-wins rule match, else prompt — lives
    // in ./permissions.ts, shared with the /api/v1/permissions route.
    // CC parity: when an `ask` tool call shares the batch with mutating
    // tool calls, skip building `pending` entirely. The ask tool body
    // fires its own interrupt from inside the tools node; surfacing the
    // tool_approval interrupt here too would render BOTH panels (ask +
    // approval) simultaneously. After the ask resolves and the graph
    // resumes to tools, the mutating tool calls will be re-evaluated by
    // the next callModel pass with their own approveTool checkpoint.
    const hasAskInBatch = toolCalls?.some((tc: any) => tc.name === "ask");
    const pending: ToolApproval[] = [];
    if (toolCalls?.length && !unattended && !hasAskInBatch) {
      for (const tc of toolCalls) {
        const meta = toolMeta[tc.name];
        if (meta?.interactive === InteractiveType.ToolApproval) {
          const verdict = evaluateToolApproval(tc.name, tc.args ?? {});
          if (verdict.verdict === "allow") {
            log.info({ toolName: tc.name, layer: verdict.layer, reason: verdict.reason }, "Auto-approved");
            continue;
          }
          if (verdict.verdict === "deny") {
            log.info({ toolName: tc.name, layer: verdict.layer }, "Auto-denied by permission rule — will block at execution");
            continue;
          }
          pending.push({
            toolCallId: tc.id, toolName: tc.name, args: tc.args ?? {},
            riskLevel: meta?.riskLevel ?? "medium",
            reason: verdict.reason,
            diff: await computeApprovalDiff(tc.name, tc.args ?? {}),
            canAlwaysAllow: meta?.alwaysAllow !== false,
          });
        }
      }
    }

    // Stamp the AI response with a wall-clock timestamp so the per-day
    // usage aggregation has a real date to bucket on (symmetric stamp
    // to runMessage's HumanMessage stamp).
    if (response && typeof response === 'object') {
      const raw = response as any;
      if (!raw.additional_kwargs || typeof raw.additional_kwargs !== 'object') raw.additional_kwargs = {};
      if (typeof raw.additional_kwargs.createdAt !== 'number') raw.additional_kwargs.createdAt = Date.now();
    }

    // ACCEPT-EDITS mode: the file-write tools (write, update, edit_persona)
    // skip the inline diff preview — the result is the post-write content,
    // not a "about to write" diff. Other tools are unaffected. The flag
    // rides on the AIMessage's metadata so the TUI's ToolCallCard reads it
    // when rendering the result.
    const acceptEdits = mode === "accept-edits";

    return {
      messages: [...orphanRemovals, response],
      pendingApprovals: pending,
      metadata: { ...(state.metadata as Record<string, unknown>), acceptEdits },
    };
  }

  function afterCallModel(state: AgentStateType): string {
    // Overflow path: route straight to reviewOutput → compactContext so
    // the LLM is never asked to compress itself.
    if (state.metadata?.needsCompaction) return "reviewOutput";
    const acmMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const last = acmMsgs[acmMsgs.length - 1];
    if (!last?.tool_calls?.length) return "reviewOutput";
    // CC parity: when an `ask` tool call shares the batch with mutating
    // tool calls, route to `tools` directly so the ask tool body fires
    // its interrupt first. Routing through `approveTool` would surface
    // both the tool_approval panel AND the ask panel simultaneously.
    // The mutating calls in the same batch get re-evaluated on the next
    // callModel pass after ask resolves (callModel skips building pending
    // when `ask` is in the batch, so no carry-over).
    const hasAsk = last.tool_calls.some((tc: any) => tc.name === "ask");
    if (hasAsk) return "tools";
    if (state.pendingApprovals?.length) return "approveTool";
    return "tools";
  }

  function approveTool(state: AgentStateType): any {
    const approvals = state.pendingApprovals ?? [];
    if (!approvals.length) return { pendingApprovals: [] };

    // Mode-aware auto-approval (Claude Code parity):
    //   bypass-permissions → auto-approve everything
    //   accept-edits       → auto-approve file-write tools (write/update/edit_persona)
    //                        still prompt for bash / network / etc.
    // Read the current mode from the shared store so a /mode flip in
    // another window takes effect on the next approval.
    const mode = getModeSnapshot();
    if (mode === "bypass-permissions") {
      log.info({ approvals: approvals.map((a) => a.toolName) }, "Auto-approved (bypass-permissions)");
      return { pendingApprovals: [], metadata: { ...(state.metadata ?? {}), toolRejected: false, autoApproved: approvals.map((a) => a.toolCallId) } };
    }
    if (mode === "accept-edits") {
      // CC modeValidation parity: in accept-edits the file-write tools
      // (write / update / edit / edit_persona) auto-allow via mutates flag.
      // For bash the auto-set is tight: mkdir / touch / rm / rmdir / mv / cp /
      // sed. Anything else still prompts. Decision per-call is owned by
      // permissions.getAcceptEditsBashVerdict.
      const isAuto = (a: ToolApproval): boolean => {
        if (toolMeta[a.toolName]?.mutates === true) return true;
        if (a.toolName === "bash" && typeof a.args?.command === "string") {
          return getAcceptEditsBashVerdict(a.args.command) === "allow";
        }
        return false;
      };
      const auto = approvals.filter(isAuto);
      const stillNeeding = approvals.filter((a) => !isAuto(a));
      log.info({ auto: auto.map((a) => a.toolName), stillNeeding: stillNeeding.map((a) => a.toolName) }, "accept-edits mode: auto edits, prompt rest");
      if (stillNeeding.length === 0) {
        return { pendingApprovals: [], metadata: { ...(state.metadata ?? {}), toolRejected: false, autoApproved: approvals.map((a) => a.toolCallId) } };
      }
      // Mixed batch: fall through to interrupt with only the non-edit ones.
      return interruptForApprovals(state, stillNeeding, auto.map((a) => a.toolCallId));
    }

    return interruptForApprovals(state, approvals);
  }

  /** The pre-mode-aware interrupt path. Extracted so the mixed
   *  accept-edits batch can call it with a subset of approvals. The
   *  optional `autoApproved` IDs ride in metadata so afterApproveTool
   *  can synthesize success ToolMessages for them. */
  function interruptForApprovals(
    state: AgentStateType,
    approvals: ToolApproval[],
    autoApproved?: string[],
  ): any {
    log.info({ approvals: approvals.map((a) => a.toolName) }, "Interrupt - awaiting human approval");

    const resumed = interrupt({
      type: "tool_approval",
      approvals: approvals.map(a => ({
        toolCallId: a.toolCallId, toolName: a.toolName, args: a.args, riskLevel: a.riskLevel, reason: a.reason,
        ...(a.diff ? { diff: a.diff } : {}),
        ...(a.canAlwaysAllow === false ? { canAlwaysAllow: false } : {}),
      })),
    }) as { behavior?: "allow" | "deny"; option?: PermissionOption; destination?: PermissionUpdateDestination; feedback?: string } | undefined;

    if (resumed?.behavior === "deny") {
      log.info({ feedback: resumed.feedback }, "Tool rejected by user");
      const suffix = resumed.feedback ? ` ${resumed.feedback}` : "";
      const interactiveIds = new Set(approvals.map(a => a.toolCallId));
      const atMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
      const lastAi = [...atMsgs].reverse().find((m: any) => getMsgType(m) === "ai") as any;
      const batchCalls: any[] = lastAi?.tool_calls ?? [];
      const rejections: ToolMessage[] = (batchCalls.length ? batchCalls : approvals).map((tc: any) => {
        const id = tc.id ?? tc.toolCallId ?? (tc.id = `tc_${crypto.randomUUID()}`);
        return new ToolMessage({
          content: interactiveIds.has(id) ? `[Rejected]${suffix}` : `[Skipped]${suffix}`,
          tool_call_id: id,
        });
      });
      return new Command({
        update: {
          pendingApprovals: [],
          messages: rejections,
          metadata: { ...(state.metadata ?? {}), toolRejected: true, ...(autoApproved ? { autoApproved } : {}) },
        },
        goto: "callModel",
      });
    }

    log.info("Tool approved");

    // accept-session: persist a CC-parity allow rule for this tool call so the
    // next similar call auto-allows. Bash rules carry the command prefix as
    // ruleContent (CC getCommandPrefixStatic parity); other tools get a whole-
    // tool allow (CC FallbackPermissionRequest parity). Default destination is
    // localSettings — CC's "don't ask again" default.
    if (resumed?.option === "accept-session" && approvals.length > 0) {
      const app = approvals[0];
      const ruleValue: PermissionRuleValue =
        app.toolName === "bash" && typeof app.args?.command === "string"
          ? { toolName: app.toolName, ruleContent: extractBashPrefix(app.args.command) }
          : { toolName: app.toolName };
      const destination = resumed.destination ?? "localSettings";
      applyPermissionUpdates([{ type: "addRules", destination, rules: [ruleValue], behavior: "allow" }]);
      log.info({ toolName: ruleValue.toolName, ruleContent: ruleValue.ruleContent, destination }, "Permission rule added (accept-session)");
    }

    // autoApproved marks the toolCallIds the user (or accept-edits
    // auto-rule) just approved so the tools node's permission re-check
    // skips its second interrupt. Without this, default-mode approvals
    // hit a silent nested interrupt that swallows tool_end — the Write
    // spinner never resolves. accept-edits mixed case unions the auto
    // set with the user-resolved stillNeeding set so neither re-interrupts.
    const nextAutoApproved = autoApproved
      ? [...autoApproved, ...approvals.map((a) => a.toolCallId)]
      : approvals.map((a) => a.toolCallId);

    return {
      pendingApprovals: [],
      // Clear any stale toolRejected from a prior turn. The metadata reducer
      // merges (never drops keys), so a rejection in turn N would otherwise
      // leave toolRejected=true forever — making afterApproveTool route every
      // LATER approval to callModel and silently skip tool execution.
      metadata: { ...(state.metadata ?? {}), toolRejected: false, autoApproved: nextAutoApproved },
    };
  }

  function afterApproveTool(state: AgentStateType): string {
    if (state.metadata?.toolRejected) return "callModel";
    return "tools";
  }

  function afterTools(_state: AgentStateType): string { return "callModel"; }

  function reviewOutput(state: AgentStateType): Partial<AgentStateType> {
    const msgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const lastAi = [...msgs].reverse().find((m: any) => getMsgType(m) === "ai");

    if (!lastAi) {
      log.warn({ sessionId: state.sessionId }, "No AI response found");
      return { phase: "done", errors: [{ node: "reviewOutput", message: "No AI response", timestamp: Date.now() }] };
    }

    const totalTokens = estimateTokens(msgs as BaseMessage[]);
    // Configurable threshold (loadConfig is the cached singleton, free).
    const cfg = loadConfig();
    const threshold = compactionThresholdTokens(_contextWindow, _maxTokens, cfg.compaction.threshold);
    // Overflow-path from callModel always wins — that path means the LLM
    // just rejected our context; we MUST compact, even if our local
    // estimate says we're under the configured threshold.
    const needsCompaction = state.metadata?.needsCompaction || totalTokens > threshold;

    if (needsCompaction) {
      log.info({ totalTokens, threshold, ratio: cfg.compaction.threshold, overflow: state.metadata?.needsCompaction }, "Context compaction needed");
    }

    // Surface compaction as a live phase BEFORE the slow compactContext node
    // runs — the phase chunk reaches the TUI this turn so the bottom spinner
    // swaps to the blue "Compacting conversation" state during the summary
    // call, not after it completes.
    return {
      phase: needsCompaction ? "compacting" : "reviewing",
      metadata: { ...state.metadata, totalTokens, threshold, needsCompaction, reviewedAt: Date.now() },
    };
  }

  function afterReview(state: AgentStateType): string {
    return state.metadata?.needsCompaction ? "compactContext" : "finalize";
  }

  async function compactContext(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const configured = config?.configurable?.compactPrompt;
    const prompt = getCompactPrompt(
      typeof configured === "string" && configured.length > 0 ? configured : undefined,
      // Hermes iterative update: pass the formatted previous summary so
      // the summarizer UPDATES rather than rewrites — preserves
      // continuity anchors across multiple compactions.
      (state.metadata as any)?.previousSummary,
    );

    // CC TUI compaction animation driver: emit `progress` chunks at
    // known phases (0 / 0.1 / 0.2 → ramp to 0.9 / 0.95 / 1.0) so the
    // SpinnerRow can fill its CC ProgressBar verbatim. The onChunk
    // callback is the same `config.configurable.onChunk` the chat
    // route wires to the SSE writer — no new plumbing needed.
    const onChunk = (config?.configurable?.onChunk as ((c: { type: string; ratio: number }) => void) | undefined);
    const emitProgress = (ratio: number): void => {
      onChunk?.({ type: "progress", ratio });
    };
    emitProgress(0);

    const msgs0: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const currentTokens = estimateTokens(msgs0);
    try {
      const { fireSessionEnd } = await import("@/services/providers/memory/hooks.js");
      const msgs = msgs0;
      const tail = keepRecentByTokens(msgs, _keepRecentTokens);
      const older = msgs.slice(0, msgs.length - tail.length);
      if (older.length >= 2 && msgs.length >= 3) {
        void fireSessionEnd({ sessionId: state.sessionId }, older);
      }
    } catch {}
    emitProgress(0.1);

    // Multi-pass compaction: if the result would still overflow on resume
    // (e.g. huge system prompt), loop, summarising more aggressively.
    // Fallback: if the LLM summary itself fails, drop the oldest messages
    // outright — losing history is strictly better than failing the turn.
    let messages = msgs0;
    // Single pass — keepRecent is token-budgeted so the kept tail is
    // predictable; summary cap is token-based so the result is bounded.
    // No loop: between passes the input + cap are unchanged, so a retry
    // can't shrink further — that's why maxPasses was removed.
    const inputTokens = estimateTokens(messages);
    let compactedOut: BaseMessage[] | null = null;
    if (inputTokens + _maxTokens <= _contextWindow) {
      log.info({ sessionId: state.sessionId, inputTokens, window: _contextWindow }, "compact skipped (already fits)");
      emitProgress(1);
    } else {
      log.info({ sessionId: state.sessionId, inputTokens, window: _contextWindow, keepRecentTokens: _keepRecentTokens }, "compact pass");
      emitProgress(0.2);
      try {
        // Ramp progress from 0.2 to 0.9 across the LLM summary call. The
        // call is a single await (no streaming), so a 200ms tick on a
        // captured-start timestamp is the most accurate proxy. Cap at
        // 0.9 — leave the 0.95 tick for after-the-call.
        const llmStartedAt = Date.now();
        const rampMs = 8_000;
        const tick = setInterval(() => {
          const elapsed = Date.now() - llmStartedAt;
          const ratio = Math.min(0.9, 0.2 + (elapsed / rampMs) * 0.7);
          emitProgress(ratio);
        }, 200);
        try {
          compactedOut = await compactMessages(
            messages, prompt, llmInvoke,
            _keepRecentTokens, _summaryMaxTokens, _toolOutputTrimChars, _tokenEst,
            Math.floor(_contextWindow * SUMMARY_INPUT_FRACTION),
          );
          if (!compactedOut) {
            // compactMessages returns null only when there's nothing worth
            // summarising — keep the existing messages and treat as no-op.
          }
        } finally {
          clearInterval(tick);
        }
        emitProgress(0.95);
      } catch (e: any) {
        emitProgress(0.95);
        // LLM summary call itself failed (context too big for the LLM,
        // timeout, etc.). Degrade to truncation — losing history is
        // strictly better than failing the turn.
        log.warn({ err: e.message }, "LLM summary failed — falling back to truncation");
        compactedOut = sanitizeToolPairs([
          new HumanMessage({
            content: `${COMPACTION_PREFIX}[Earlier context was truncated to fit the model window; only the most recent turns remain below.]${COMPACTION_SUFFIX}`,
            id: "__compaction_summary__",
            additional_kwargs: { kind: "compaction_summary" } as any,
          }),
          ...keepRecentByTokens(messages, _keepRecentTokens),
        ]);
      }
    }

    let finalMessages: BaseMessage[] = compactedOut ?? (messages as BaseMessage[]);
    // The summary rides as the stable-id HumanMessage in compactedOut; surface
    // its text (markers stripped) on the event so the TUI / live2d render the
    // compressed content, not just the before/after counts.
    const summaryMsg = compactedOut?.find((m: any) => (m as any).id === "__compaction_summary__");
    const summary = summaryMsg ? stripCompactionMarkers(extractText((summaryMsg as any).content || "")) : undefined;
    // Stamp the clean summary + before/after onto the persisted message so a
    // renderer reloading from checkpoint shows the banner without re-deriving
    // it from the wrapper text; live renderers read the same fields off the
    // event payload. absent on pre-change checkpoints → bridges fall back.
    if (summaryMsg && summary) {
      (summaryMsg as any).additional_kwargs = {
        ...((summaryMsg as any).additional_kwargs ?? {}),
        summary,
        before: msgs0.length,
        after: finalMessages.length,
      };
    }
    log.info({ before: msgs0.length, after: finalMessages.length }, "Context compacted");
    // Only signal completion when a summary was actually produced. Without this
    // guard the skip band (over the soft threshold but still fits in the window)
    // routes here every turn, skips, and would dispatch with before===after —
    // surfacing a spurious "compacted" banner/toast on the TUI + live2d.
    if (compactedOut) {
      dispatch(EVENTS.COMPACTION_DONE, {
        sessionId: state.sessionId,
        before: msgs0.length,
        after: finalMessages.length,
        ...(summary ? { summary } : {}),
      });
    }
    // CC `createPostCompactFileAttachments` (compact.ts:1415) parity: re-attach up
    // to POST_COMPACT_MAX_FILES_TO_RESTORE most-recently-accessed files so the
    // model resumes with full file context instead of re-issuing read calls.
    // Order: summary → restored files → tail. Paths already in the tail as read
    // tool calls (CC `collectReadToolFilePaths`) are excluded. Each file re-read
    // from disk (CC does this through `generateFileAttachment` → `FileReadTool`;
    // Lucky calls `readFile` directly) and capped at POST_COMPACT_MAX_TOKENS_PER_FILE
    // tokens. Total budget POST_COMPACT_TOKEN_BUDGET = 50_000 across all files.
    const tail = finalMessages.filter((m: any) => (m as any).id !== "__compaction_summary__");
    const preservedPaths = new Set<string>();
    for (const m of tail) {
      const tcs = (m as any).tool_calls;
      if (Array.isArray(tcs)) for (const tc of tcs) if (tc?.args?.file_path) preservedPaths.add(tc.args.file_path);
    }
    try {
      const { pickFastResumePaths, POST_COMPACT_MAX_TOKENS_PER_FILE, POST_COMPACT_TOKEN_BUDGET } = await import("@/services/read-state.js");
      const { readFile, resolveMaxTokens } = await import("@/services/filesystem.js");
      const candidatePaths = pickFastResumePaths(state.sessionId, preservedPaths);
      // Re-read each candidate from disk (CC re-reads via `FileReadTool`; Lucky
      // calls `readFile` directly so the per-file 5K token cap the read tool
      // normally enforces is honored). The cap is passed via `opts.tokens`
      // so `readFile` applies the CC `validateContentTokens` post-read cap
      // at the source — `capByTokens` after the fact is a defense-in-depth
      // secondary for the (very rare) case where the model's BPE differs
      // from `readFile`'s. Discarded silently on read error — the resume
      // is best-effort, never blocks the turn.
      const resumed: Array<{ path: string; content: string }> = [];
      let usedTokens = 0;
      // Re-derive the per-file cap from the env-var-resolved value so a
      // user who lowered CLAUDE_CODE/LUCKY_FILE_READ_MAX_OUTPUT_TOKENS for
      // fast-resume gets the new cap here too (not just the 25K default).
      // The post-compact cap is the SMALLER of the env-var value and the
      // hardcoded POST_COMPACT_MAX_TOKENS_PER_FILE, so a 50K env override
      // doesn't blow the per-file restore budget.
      const envTokens = resolveMaxTokens();
      const perFileCap = Math.min(POST_COMPACT_MAX_TOKENS_PER_FILE, envTokens);
      for (const path of candidatePaths) {
        if (usedTokens >= POST_COMPACT_TOKEN_BUDGET) break;
        let raw: string;
        try { raw = (await readFile(path, state.sessionId, { tokens: perFileCap })) as string; } catch { continue; }
        if (!raw || raw.startsWith("Error:")) continue;
        const capped = capByTokens(raw, perFileCap, _tokenEst);
        const tok = _tokenEst(capped);
        if (usedTokens + tok > POST_COMPACT_TOKEN_BUDGET) continue;
        resumed.push({ path, content: capped });
        usedTokens += tok;
      }
      if (resumed.length > 0) {
        const body = resumed.map(({ path, content }) => `--- ${path} ---\n${content}`).join("\n\n");
        const resumeMsg = new HumanMessage({
          content: `[Fast resume after compaction — recently read files re-attached for context]\n\n${body}`,
          id: "__compaction_resume__",
          additional_kwargs: { kind: "compaction_resume" } as any,
        });
        const summaryMsg = finalMessages.find((m: any) => (m as any).id === "__compaction_summary__");
        finalMessages = [summaryMsg, resumeMsg, ...tail] as any;
      }
    } catch (e: any) {
      log.warn({ err: e.message }, "fast-resume attachment failed (non-fatal)");
    }
    // Summary rides as a persistent HumanMessage with stable id
    // "__compaction_summary__" — messagesStateReducer replaces it in place
    // on the next compact so we never accumulate. NOT a SystemMessage:
    // ensureSystemFirst keeps only the last SystemMessage, which would
    // shadow the persona / knowledge / skills system prompt.
    // Use individual RemoveMessage entries instead of REMOVE_ALL_MSG.
    // REMOVE_ALL_MESSAGES clears the channel to {} (the LangGraph initial
    // value for an empty annotation), which leaves channel_values.messages
    // as a non-iterable {} in the checkpoint — crash when getState() or
    // sessions.ts tries to read it. Individual removals keep the channel
    // as a proper array at every intermediate checkpoint write.
    // Guard: skip messages without a string id — messagesStateReducer
    // can't match an id-less RemoveMessage and serializes it as {} into
    // the channel, crashing the next LLM call with MESSAGE_COERCION_FAILURE.
    const removeOld = (Array.isArray(state.messages) ? state.messages : [])
      .filter((m: any) => typeof m?.id === "string")
      .map((m: any) => new RemoveMessage({ id: m.id }));
    return new Command({
      update: {
        messages: [...removeOld, ...finalMessages],
        metadata: {
          ...state.metadata,
          needsCompaction: false,
          previousSummary: summary ? formatCompactSummary(summary) : undefined,
          compactionSummaryAt: Date.now(),
          preCompactionCount: msgs0.length,
        },
      },
      goto: "callModel",
    }) as Partial<AgentStateType>;
  }

  async function finalize(state: AgentStateType): Promise<Partial<AgentStateType>> {
    // Stop plugin hooks fire at turn end (side-effect observers).
    try {
      const { hasHooks, runHooks } = await import("@/services/plugins/hooks.js");
      if (hasHooks("Stop")) await runHooks({ sessionId: state.sessionId, event: "Stop" });
    } catch {}
    if (state.errors?.length) {
      log.warn({ errors: state.errors.map(e => e.node) }, "Graph completed with errors");
    }
    // Agent-to-agent @mention routing: when the AI's last message addresses
    // another registered agent via @name, queue the message as a pending
    // command on that agent. The target agent picks it up at its next turn
    // boundary via consumeCommand(). Mirrors how the TUI /command routes
    // mid-run steering to a child agent.
    const finalMsgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
    const last = finalMsgs[finalMsgs.length - 1];
    if (last && (last as any).role === "ai") {
      const text = typeof (last as any).content === "string"
        ? (last as any).content
        : ((last as any).content ?? []).filter((p: any) => p?.type === "text").map((p: any) => p.text).join("");
      if (text) {
        const registered = new Set(registry.listAgents().map((a) => a.name));
        if (registered.size > 0) {
          const seen = new Set<string>();
          for (const m of text.matchAll(/(?:^|\s)@([\w-]+)/g)) {
            const name = m[1];
            if (seen.has(name) || !registered.has(name)) continue;
            seen.add(name);
            if (registry.queueCommand(name, text)) {
              log.debug({ target: name }, "Queued @mention command");
            }
          }
        }
      }
    }
    log.debug({ phase: "done", msgCount: finalMsgs.length }, "Graph finalized");
    return { phase: "done", metadata: { ...state.metadata, needsCompaction: false, finalizedAt: Date.now() } };
  }

  return {
    initSession,
    routeIntent,
    callModel,
    afterCallModel,
    approveTool,
    afterApproveTool,
    tools: makeToolsNode(),
    afterTools,
    reviewOutput,
    afterReview,
    compactContext,
    finalize,
  };
}

/** Build the `tools` graph node — walks the last AIMessage's `tool_calls`
 *  and executes each against the union of builtins + per-call passed
 *  tools (read from `configurable.extraTools`, so callers can inject
 *  tools without re-compiling the graph). Passed tools are wrapped
 *  passthroughs whose bodies return a stub — the real effect happens
 *  client-side via SSE `tool_start`. Unknown tool names get a
 *  "not available" message so the LLM can self-correct.
 *
 *  Interactive tools call `interrupt()` to pause for approval; the
 *  resume path picks the payload up via the graph's `Command({resume})`
 *  and continues with a real `ToolMessage` either way.
 *
 *  @returns LangGraph node function `(state, config?) => state-update`. */
export function makeToolsNode(): (state: AgentStateType, config?: any) => Promise<Partial<AgentStateType>> {
  // Tool bodies that call `interrupt()` (e.g. ask tool) need that
  // exception to propagate up to the graph so LangGraph can pause and
  // wait for a resume. Catching it here as a generic error would turn
  // the interrupt into a "tool failed" ToolMessage and the agent would
  // loop forever.
  return async function runTools(state: AgentStateType, config?: any): Promise<Partial<AgentStateType>> {
    const extraTools: StructuredTool[] = (config?.configurable?.extraTools as StructuredTool[]) ?? [];
    const toolMap = new Map<string, StructuredTool>();
    for (const t of tools) toolMap.set(t.name, t);
    for (const t of extraTools) toolMap.set(t.name, t);
    const rtMsgs: any[] = Array.isArray(state.messages) ? state.messages : [];
    const last = rtMsgs[rtMsgs.length - 1];
    const calls: Array<{ name: string; id?: string; args?: any }> = last?.tool_calls ?? [];
    if (calls.length === 0) return { messages: [] };
    const sid = state.sessionId || config?.configurable?.thread_id || DEFAULT_SESSION;
    // Probe once whether any PreToolUse/PostToolUse hooks are registered; the
    // per-call fire then skips the await+spawn entirely in the common case.
    let hookCaps: { pre: boolean; post: boolean } | undefined;
    try {
      const { hasHooks } = await import("@/services/plugins/hooks.js");
      const pre = hasHooks("PreToolUse"), post = hasHooks("PostToolUse");
      if (pre || post) hookCaps = { pre, post };
    } catch {}
    const messages: ToolMessage[] = [];
    for (const call of calls) {
      const tool = toolMap.get(call.name);
      // Always provide a non-empty tool_call_id — Anthropic rejects tool
      // results that don't reference a prior tool_use (error 2013). When
      // the AIMessage arrives without an id (some proxies, or non-streaming
      // responses that lost it), fall back to a stable synthetic id.
      const toolCallId = call.id || (call.id = `tc_${crypto.randomUUID()}`);
      // PreToolUse: a block skips the tool and returns the reason as the
      // result so the model sees why its call didn't run.
      if (tool && hookCaps?.pre) {
        try {
          const { runHooks } = await import("@/services/plugins/hooks.js");
          const hr = await runHooks({ sessionId: sid, event: "PreToolUse", toolName: call.name, toolInput: call.args });
          if (hr.block) {
            messages.push(new ToolMessage({ content: `[Blocked by hook: ${hr.block}]`, tool_call_id: toolCallId }));
            continue;
          }
        } catch {}
      }
      // Permission re-check at execution authority (CC `canUseTool` parity —
      // `checkPermissionsAndCallTool` in CC's toolExecution.ts:599 calls
      // `canUseTool` before invoking the tool, blocking on "ask" via the UI
      // queue). Three outcomes:
      //   deny  → emit [Blocked] and skip (mirrors the hook-block path)
      //   prompt + default mode → interrupt(), graph pauses, UI renders approval
      //   allow / bypass-permissions / accept-edits → fall through and run
      try {
        const v = evaluateToolApproval(call.name, call.args ?? {});
        if (v.verdict === "deny") {
          messages.push(new ToolMessage({ content: `[Blocked: ${v.reason}]`, tool_call_id: toolCallId }));
          continue;
        }
        // CC parity: gate on `interactive === ToolApproval` so read-only tools
        // (read, grep, glob, memory_search) auto-run. Skip if approveTool
        // already handled this call (avoids a SECOND interrupt that the
        // streamAgent doesn't know about — it would block tool execution
        // forever). approveTool records its decisions in metadata.autoApproved.
        const meta = toolMeta[call.name];
        const autoApproved = (state.metadata as any)?.autoApproved as string[] | undefined;
        const alreadyHandled = !!autoApproved?.includes(toolCallId);
        if (v.verdict === "prompt" && meta?.interactive === InteractiveType.ToolApproval && getModeSnapshot() === "default" && !alreadyHandled) {
          const resumed = interrupt({
            type: "tool_approval",
            approvals: [{
              toolCallId, toolName: call.name, args: call.args ?? {},
              riskLevel: meta?.riskLevel ?? "medium",
              reason: v.reason,
              canAlwaysAllow: meta?.alwaysAllow !== false,
            }],
          }) as { behavior?: "allow" | "deny" } | undefined;
          if (resumed?.behavior === "deny") {
            messages.push(new ToolMessage({ content: `[Rejected]`, tool_call_id: toolCallId }));
            continue;
          }
        }
      } catch (e: any) {
        if (isGraphInterrupt(e)) throw e;
      }
      try {
        // Pass tool result through as-is: string | ContentBlock[] | object.
        // LangChain / ChatAnthropic serialise arrays into provider-native
        // blocks (e.g. image_url → Anthropic image), but JSON.stringify
        // would flatten arrays into opaque text and the LLM would lose
        // every image / audio / file block in the result.
        let output: any;
        if (tool) {
          output = await tool.invoke(call.args ?? {}, config);
          if (output == null) output = "";
          else if (typeof output !== "string" && !Array.isArray(output)) output = JSON.stringify(output);
          // PostToolUse: a modify decision replaces the tool's output.
          if (hookCaps?.post) {
            try {
              const { runHooks } = await import("@/services/plugins/hooks.js");
              const hr = await runHooks({ sessionId: sid, event: "PostToolUse", toolName: call.name, toolInput: call.args, toolResponse: output });
              if (hr.modify) output = hr.modify;
            } catch {}
          }
        } else {
          output = `Tool "${call.name}" not available.`;
        }
        messages.push(new ToolMessage({ content: output, tool_call_id: toolCallId }));
      } catch (e: any) {
        if (isGraphInterrupt(e)) throw e;
        messages.push(new ToolMessage({ content: `Error: ${e.message}`, tool_call_id: toolCallId }));
      }
    }
    return { messages };
  };
}
