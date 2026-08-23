import { isMediaBlock } from "../../services/session/blobs.mjs";
import { getMsgType } from "./types.mjs";
import { sanitizeToolMessages, stripCompactionMarkers } from "./sanitize.mjs";
import { estimateTokens } from "./cache.mjs";
import { CONTENT_HEAD, CONTENT_MAX, CONTENT_TAIL, FALLBACK_SUMMARY_MAX_CHARS, MIN_SUMMARY_TOKENS, SUMMARY_END_MARKER, SUMMARY_RATIO, SUMMARY_TARGET_RATIO, TOOL_ARGS_HEAD, TOOL_ARGS_MAX } from "../core/compression-constants.mjs";
import { HumanMessage } from "@langchain/core/messages";
//#region src/agents/graph/compact.ts
function roleOf(m) {
	const t = getMsgType(m);
	if (t === "human") return "user";
	if (t === "ai") return "assistant";
	return t ?? "system";
}
function isImagePart(p) {
	if (!p || typeof p !== "object") return false;
	return p.type === "image" || p.type === "image_url" || p.type === "input_image" || isMediaBlock(p);
}
/** Shallow clone of a BaseMessage with a patched field, preserving the class
*  (so `_getType()` / `tool_calls` getter survive on the wire). Same pattern
*  `cache.ts` / `trim.ts` use. */
function cloneWith(m, patch) {
	return new (m.constructor ?? HumanMessage)({
		...m,
		...patch
	});
}
/** Best-effort text view of message content (for contains-checks / display). */
function contentText(c) {
	if (c == null) return "";
	if (typeof c === "string") return c;
	if (Array.isArray(c)) {
		const parts = [];
		for (const b of c) if (typeof b === "string") parts.push(b);
		else if (b && typeof b === "object" && typeof b.text === "string") parts.push(b.text);
		return parts.join("\n");
	}
	return String(c);
}
/** Token budget for one message (content + tool calls). Uses the same BPE
*  estimator the rest of the loop uses. */
function msgTokens(m) {
	return estimateTokens([m]);
}
function listTokens(msgs) {
	return estimateTokens(msgs);
}
/** Tool calls on an assistant message, normalized to `{id,name,argsStr}` from
*  either LangChain v1 `tool_calls` or the OpenAI `additional_kwargs` shape. */
function extractToolCalls(m) {
	const out = [];
	for (const tc of m.tool_calls ?? []) out.push({
		id: tc?.id ?? "",
		name: tc?.name ?? "unknown",
		argsStr: tc?.args !== void 0 ? JSON.stringify(tc.args) : ""
	});
	for (const tc of m.additional_kwargs?.tool_calls ?? []) {
		const fn = tc?.function ?? {};
		const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {});
		out.push({
			id: tc?.id ?? "",
			name: fn.name ?? "unknown",
			argsStr: args
		});
	}
	return out;
}
/** Recursively shrink long string leaves inside a parsed JSON value, keeping
*  the structure valid JSON (Hermes `_truncate_tool_call_args_json._shrink`). */
function shrinkLongStrings(obj, headChars) {
	if (typeof obj === "string") return obj.length > headChars ? obj.slice(0, headChars) + "...[truncated]" : obj;
	if (Array.isArray(obj)) return obj.map((v) => shrinkLongStrings(v, headChars));
	if (obj && typeof obj === "object") {
		const o = {};
		for (const [k, v] of Object.entries(obj)) o[k] = shrinkLongStrings(v, headChars);
		return o;
	}
	return obj;
}
/** One-line informative stub for a tool call + its result (Hermes
*  `_summarize_tool_result`). Lucky tool vocabulary; falls back to a generic
*  `name(args) → N chars` line for unknown tools. */
function summarizeToolStub(toolName, argsStr, content) {
	let args = {};
	try {
		args = argsStr ? JSON.parse(argsStr) : {};
	} catch {}
	const text = content || "";
	const chars = text.length;
	const lines = text.trim() ? text.split("\n").length : 0;
	const a = (k, dflt = "?") => args && typeof args === "object" && args[k] != null ? String(args[k]) : dflt;
	switch (toolName) {
		case "bash":
		case "terminal": {
			const cmd = a("command", "");
			const ec = text.match(/"exit_code"\s*:\s*(-?\d+)|exit code\s*(\d+)/i);
			return `[${toolName}] ran \`${cmd.slice(0, 80)}\` -> exit ${ec ? ec[1] ?? ec[2] : "?"}, ${lines} lines`;
		}
		case "read":
		case "read_file": return `[${toolName}] read ${a("file_path", a("path"))} (${chars.toLocaleString()} chars)`;
		case "write":
		case "write_file": return `[${toolName}] wrote ${a("file_path", a("path"))} (${lines} lines)`;
		case "edit":
		case "patch": return `[${toolName}] ${a("mode", "edit")} in ${a("file_path", a("path"))} (${chars.toLocaleString()} chars)`;
		case "grep":
		case "search_files": return `[${toolName}] search '${a("pattern")}' in ${a("path", ".")} -> ${text.match(/(\d+)\s*(match|result)/i)?.[1] ?? "?"} hits (${chars.toLocaleString()} chars)`;
		case "glob": return `[glob] pattern '${a("pattern")}' -> ${lines} entries`;
		case "web_search":
		case "web_fetch": return `[${toolName}] ${a("query", a("url"))} (${chars.toLocaleString()} chars)`;
		case "task_create":
		case "delegate_task":
		case "subagent": return `[${toolName}] '${a("goal", a("subject")).slice(0, 60)}' (${chars.toLocaleString()} chars)`;
		case "memory": return `[memory] ${a("action")} on ${a("target")}`;
		case "skill": return `[skill] ${a("name", a("action"))} (${chars.toLocaleString()} chars)`;
		case "ask": return "[ask] asked user a question";
		default: return `[${toolName}]${argsStr ? `(${argsStr.slice(0, 60)})` : ""} -> ${chars.toLocaleString()} chars`;
	}
}
/** Replace old tool-result content with 1-line stubs, dedupe identical
*  results, truncate oversized tool-call args, and strip old image parts —
*  all OUTSIDE the protected tail. Hermes `_prune_old_tool_results`. */
function pruneOldToolResults(messages, protectTailCount, protectTailTokens) {
	if (!messages.length) return {
		messages,
		pruned: 0
	};
	const result = messages.slice();
	let pruned = 0;
	const callIdToTool = /* @__PURE__ */ new Map();
	for (const m of result) {
		if (roleOf(m) !== "assistant") continue;
		for (const tc of extractToolCalls(m)) if (tc.id) callIdToTool.set(tc.id, {
			name: tc.name,
			argsStr: tc.argsStr
		});
	}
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
	const contentHashes = /* @__PURE__ */ new Map();
	for (let i = result.length - 1; i >= 0; i--) {
		const m = result[i];
		if (roleOf(m) !== "tool") continue;
		const content = m.content;
		if (typeof content !== "string" || content.length < 200) continue;
		const h = simpleStableHash(content);
		if (contentHashes.has(h)) {
			result[i] = cloneWith(m, { content: "[Duplicate tool output — same content as a more recent call]" });
			pruned++;
		} else contentHashes.set(h, String(m.tool_call_id ?? i));
	}
	for (let i = 0; i < pruneBoundary; i++) {
		const m = result[i];
		if (roleOf(m) !== "tool") continue;
		const content = m.content;
		if (Array.isArray(content)) {
			if (content.some(isImagePart)) {
				const stripped = content.map((b) => isImagePart(b) ? {
					type: "text",
					text: "[screenshot removed to save context]"
				} : b);
				result[i] = cloneWith(m, { content: stripped });
				pruned++;
			}
			continue;
		}
		if (typeof content !== "string" || !content || content.startsWith("[Duplicate tool output")) continue;
		if (content.length > 200) {
			const tc = callIdToTool.get(String(m.tool_call_id ?? "")) ?? {
				name: "unknown",
				argsStr: ""
			};
			result[i] = cloneWith(m, { content: summarizeToolStub(tc.name, tc.argsStr, content) });
			pruned++;
		}
	}
	for (let i = 0; i < pruneBoundary; i++) {
		const m = result[i];
		if (roleOf(m) !== "assistant") continue;
		const tcs = m.tool_calls;
		if (!Array.isArray(tcs) || !tcs.length) continue;
		let modified = false;
		const newTcs = tcs.map((tc) => {
			if ((tc?.args !== void 0 ? JSON.stringify(tc.args) : "").length > 500) {
				modified = true;
				return {
					...tc,
					args: shrinkLongStrings(tc.args, TOOL_ARGS_HEAD)
				};
			}
			return tc;
		});
		if (modified) result[i] = cloneWith(m, { tool_calls: newTcs });
	}
	return {
		messages: result,
		pruned
	};
}
function simpleStableHash(s) {
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0;
	return h.toString(36);
}
/** True if a message is a persisted compaction-summary handoff. */
function isCompactionSummary(m) {
	return m?.additional_kwargs?.kind === "compaction_summary" || m?.id === "__compaction_summary__" || contentText(m?.content).includes("[CONTEXT COMPACTION");
}
/** Total head message count to protect: system prompt (if first) + the first
*  N non-system messages, where N DECAYS to 0 once a prior compaction exists
*  (early turns are already in the handoff summary — don't fossilize them). */
function protectHeadSize(messages, hasPreviousSummary) {
	return (messages.length && roleOf(messages[0]) === "system" ? 1 : 0) + (hasPreviousSummary ? 0 : 3);
}
/** Push a compress-start boundary forward past orphan tool results. */
function alignBoundaryForward(messages, idx) {
	while (idx < messages.length && roleOf(messages[idx]) === "tool") idx++;
	return idx;
}
/** Pull a compress-end boundary backward past a tool-result group to its
*  parent assistant, so the whole group is summarised together. */
function alignBoundaryBackward(messages, idx) {
	if (idx <= 0 || idx >= messages.length) return idx;
	let check = idx - 1;
	while (check >= 0 && roleOf(messages[check]) === "tool") check--;
	if (check >= 0 && roleOf(messages[check]) === "assistant" && extractToolCalls(messages[check]).length) return check;
	return idx;
}
function findLastUserIdx(messages, headEnd) {
	for (let i = messages.length - 1; i >= headEnd; i--) {
		const m = messages[i];
		if (roleOf(m) === "user" && !isCompactionSummary(m)) return i;
	}
	return -1;
}
function findLastAssistantIdx(messages, headEnd) {
	let lastAny = -1;
	for (let i = messages.length - 1; i >= headEnd; i--) {
		const m = messages[i];
		if (roleOf(m) !== "assistant") continue;
		if (lastAny < 0) lastAny = i;
		const c = m.content;
		if (typeof c === "string" && c.trim()) return i;
		if (Array.isArray(c) && c.some((b) => typeof b?.text === "string" && b.text.trim())) return i;
	}
	return lastAny;
}
/** Index after the full turn-pair (user → assistant → tool*) starting at user_idx. */
function findTurnPairEnd(messages, userIdx) {
	const n = messages.length;
	let idx = userIdx + 1;
	if (idx >= n || roleOf(messages[idx]) !== "assistant") return idx;
	idx++;
	while (idx < n && roleOf(messages[idx]) === "tool") idx++;
	return idx;
}
function ensureLastUserInTail(messages, cutIdx, headEnd) {
	const lastUser = findLastUserIdx(messages, headEnd);
	if (lastUser < 0 || lastUser >= cutIdx) return cutIdx;
	const adjusted = Math.max(lastUser, headEnd + 1);
	if (adjusted > lastUser) return Math.max(findTurnPairEnd(messages, lastUser), headEnd + 1);
	return adjusted;
}
function ensureLastAssistantInTail(messages, cutIdx, headEnd) {
	const lastAsst = findLastAssistantIdx(messages, headEnd);
	if (lastAsst < 0 || lastAsst >= cutIdx) return cutIdx;
	return Math.max(alignBoundaryBackward(messages, lastAsst), headEnd + 1);
}
/** Walk backward from the end accumulating tokens until the budget is reached.
*  Bounded message-count floor, 1.5× soft ceiling, raw-budget re-walk fallback
*  when the whole transcript fits, and the user/assistant tail anchors. Hermes
*  `_find_tail_cut_by_tokens`. */
function findTailCutByTokens(messages, headEnd, tokenBudget) {
	const n = messages.length;
	const availableTail = Math.max(0, n - headEnd - 1);
	const minTailFloor = Math.max(3, Math.min(20, 8));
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
/** Render middle turns into labelled text with per-message + per-args char
*  caps so the summariser's window isn't blown by one giant tool dump. Hermes
*  `_serialize_for_summary` (without the redaction layer — Lucky redacts in
*  the prompt preamble). */
function serializeForSummary(turns) {
	const cap = (s, max) => s.length <= max ? s : s.slice(0, CONTENT_HEAD) + "\n...[truncated]...\n" + s.slice(-CONTENT_TAIL);
	const parts = [];
	for (const m of turns) {
		const role = roleOf(m);
		const text = cap(contentText(m.content), CONTENT_MAX);
		if (role === "tool") {
			parts.push(`[TOOL RESULT ${m.tool_call_id ?? ""}]: ${text}`);
			continue;
		}
		if (role === "assistant") {
			const tcs = extractToolCalls(m);
			let body = text;
			if (tcs.length) body += "\n[Tool calls:\n" + tcs.map((tc) => `  ${tc.name}(${cap(tc.argsStr, TOOL_ARGS_MAX)})`).join("\n") + "\n]";
			parts.push(`[ASSISTANT]: ${body}`);
			continue;
		}
		parts.push(`[${role.toUpperCase()}]: ${text}`);
	}
	return parts.join("\n\n");
}
function isAiMessage(m) {
	if (typeof m._getType === "function" && m._getType() === "ai") return true;
	return getMsgType(m) === "ai";
}
function toolFingerprint(ai) {
	return (ai.tool_calls ?? ai.additional_kwargs?.tool_calls ?? []).map((tc) => `${tc.name ?? ""}::${JSON.stringify(tc.args ?? tc.function?.arguments ?? {})}`).sort().join("|");
}
/** 3-strike identical-tool-call loop → abort compaction (surface the loop).
*  Guard: a tool-less assistant message (empty fingerprint — plain text
*  replies) breaks the streak; without it three consecutive text-only turns
*  fingerprint "" === "" === "" and trip the loop, so text-only sessions
*  could never compact. */
function detectToolLoop(msgs) {
	const fps = [];
	for (let i = msgs.length - 1; i >= 0 && fps.length < 3; i--) {
		if (!isAiMessage(msgs[i])) continue;
		const fp = toolFingerprint(msgs[i]);
		if (!fp) return false;
		fps.push(fp);
	}
	return fps.length === 3 && fps[0] === fps[1] && fps[1] === fps[2];
}
const PATH_KEYS = [
	"file_path",
	"path",
	"file",
	"filepath"
];
const SHORT_KEYS = [
	"command",
	"query",
	"pattern",
	"url",
	"subject",
	"goal",
	"action"
];
function parseArgs(argsStr) {
	if (!argsStr) return {};
	try {
		return JSON.parse(argsStr);
	} catch {
		return {};
	}
}
/** Notable scalar values from a tool-call args object: file paths + the single
*  most informative short key (command/query/pattern/…), for the digest. */
function summarizeToolArgs(args) {
	const paths = [];
	let hint = "";
	if (args && typeof args === "object") {
		for (const [k, v] of Object.entries(args)) if (PATH_KEYS.includes(k) && typeof v === "string") paths.push(v);
		else if (!hint && SHORT_KEYS.includes(k) && typeof v === "string") hint = `${k}=${v}`;
	}
	return {
		paths,
		hint
	};
}
/** First error-ish line in a tool result (traceback / "error:" / nonzero exit). */
function extractErrorLine(text) {
	for (const raw of text.split("\n")) {
		const l = raw.trim();
		if (!l) continue;
		if (/^(error|traceback|exception|failed|cannot|no such|not found|command exited)/i.test(l)) return l;
		if (/\b(error|exception|errno)\b/i.test(l) && l.length < 200) return l;
	}
	return "";
}
function buildStaticFallbackSummary(messages) {
	const lines = [];
	const filePaths = /* @__PURE__ */ new Set();
	const errors = [];
	let totalChars = 0;
	const add = (s, perTurnCap) => {
		if (!s || totalChars >= 8e3) return;
		const capped = s.length > perTurnCap ? `${s.slice(0, perTurnCap)}…` : s;
		lines.push(capped);
		totalChars += capped.length;
	};
	for (const m of messages) {
		const role = roleOf(m);
		const text = contentText(m.content);
		if (role === "user") add(`• User: ${text.trim().replace(/\s+/g, " ")}`, 700);
		else if (role === "assistant") for (const tc of extractToolCalls(m)) {
			const { paths, hint } = summarizeToolArgs(parseArgs(tc.argsStr));
			paths.forEach((p) => filePaths.add(p));
			add(`• Tool: ${tc.name}${hint ? ` (${hint})` : ""}`, 260);
		}
		else if (role === "tool") {
			const err = extractErrorLine(text);
			if (err) errors.push(err);
		}
	}
	const sections = ["# Context Summary (compacted — earlier turns summarized)", ...lines];
	if (filePaths.size) sections.push(`\nKey files touched: ${[...filePaths].slice(0, 40).join(", ")}`);
	if (errors.length) sections.push(`\nErrors encountered:\n${errors.slice(-10).map((e) => `- ${e}`).join("\n")}`);
	let out = sections.join("\n");
	if (out.length > 8e3) out = out.slice(0, FALLBACK_SUMMARY_MAX_CHARS);
	return out;
}
/** Compress `messages` into head + summary + token-budgeted tail. Returns the
*  new list (with `RemoveMessage` purge sentinels for any dropped tool rows
*  prepended), or `null` to signal "skip compaction this turn" (tool loop /
*  summariser failure / nothing to compress). Caller (`runCompaction`) owns
*  the lock, cooldown gate, fallback, and fast-resume. */
async function compactMessages(messages, prompt, llmCall, opts) {
	if (detectToolLoop(messages)) return null;
	const hasPreviousSummary = messages.some(isCompactionSummary);
	const tailBudget = Math.floor(opts.thresholdTokens * SUMMARY_TARGET_RATIO);
	let working = pruneOldToolResults(messages, 20, tailBudget).messages;
	let compressStart = alignBoundaryForward(working, protectHeadSize(working, hasPreviousSummary));
	let compressEnd = findTailCutByTokens(working, compressStart, tailBudget);
	if (compressStart >= compressEnd) {
		if (!opts.force) return null;
		const minTail = Math.max(2, Math.min(20, 8));
		compressEnd = Math.max(compressStart + 1, working.length - minTail);
		compressEnd = alignBoundaryBackward(working, compressEnd);
		compressEnd = ensureLastUserInTail(working, compressEnd, compressStart);
		compressEnd = ensureLastAssistantInTail(working, compressEnd, compressStart);
		if (compressStart >= compressEnd) return null;
	}
	const summaryIdx = working.findIndex((m, i) => i >= compressStart && i < compressEnd && isCompactionSummary(m));
	if (summaryIdx >= 0) {
		working = working.slice(0, summaryIdx).concat(working.slice(summaryIdx + 1));
		compressStart = alignBoundaryForward(working, protectHeadSize(working, true));
	}
	const turns = working.slice(compressStart, compressEnd);
	if (!turns.length) return null;
	const summaryMax = Math.min(opts.summaryMaxTokens || opts.contextWindow * .05, opts.contextWindow * .05);
	const budget = Math.max(MIN_SUMMARY_TOKENS, Math.min(Math.floor(listTokens(turns) * SUMMARY_RATIO), summaryMax));
	let summary = "";
	try {
		const res = await llmCall([{
			role: "system",
			content: "You are a careful conversation summarizer."
		}, {
			role: "user",
			content: `${prompt}\n\n---\n\n${serializeForSummary(turns)}`
		}]);
		summary = stripCompactionMarkers(typeof res.content === "string" ? res.content : String(res.content ?? ""));
	} catch {
		return null;
	}
	if (!summary) return null;
	if (opts.tokenCount(summary) > budget) summary = summary.slice(0, Math.max(0, budget * 4)) + "...";
	const summaryMsg = new HumanMessage({
		content: `${summary}\n\n${SUMMARY_END_MARKER}`,
		id: "__compaction_summary__",
		additional_kwargs: {
			kind: "compaction_summary",
			before: messages.length,
			after: 0
		}
	});
	const head = working.slice(0, compressStart);
	const tail = working.slice(compressEnd);
	let assembled = [
		...head,
		summaryMsg,
		...tail
	];
	const { messages: clean, removals } = sanitizeToolMessages(assembled);
	summaryMsg.additional_kwargs = {
		...summaryMsg.additional_kwargs,
		before: messages.length,
		after: clean.length,
		summarized: turns.length
	};
	return [...removals, ...clean];
}
//#endregion
export { buildStaticFallbackSummary, compactMessages, detectToolLoop };
