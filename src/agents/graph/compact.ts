/** Compaction: summarise older messages + detect tool-call loops so the LLM
 *  gets a fresh context window when growth exceeds the model budget.
 *  Routes through the LLM with a compaction prompt; the result is written
 *  back into the checkpoint as a HumanMessage with `kind: "compaction_summary"`. */
import type { BaseMessage } from "@langchain/core/messages";
import { HumanMessage, RemoveMessage } from "@langchain/core/messages";
import { sanitizeToolMessages, stripCompactionMarkers } from "./sanitize.js";
import { estimateTokens } from "./cache.js";
import { applyCacheControl, stripOldImages, keepRecentByTokens } from "./cache.js";
import { trimToolOutputs } from "./trim.js";

/** Fraction of the context window that older messages must consume before
 *  automatic compaction kicks in. */
export const SUMMARY_INPUT_FRACTION = 0.1;

function compactionThresholdTokens(window: number, maxOut: number, pct: number): number {
  return Math.max(0, (window - maxOut) * pct);
}

/** Tool-call loop detection: hash the last N tool-call ids + args; if the
 *  same fingerprint repeats 3× in a row, abort compaction (let the loop
 *  surface to the user instead of compacting past it). */
function toolFingerprint(ai: any): string {
  const tcs = ai.tool_calls ?? ai.additional_kwargs?.tool_calls ?? [];
  return tcs.map((tc: any) => `${tc.id ?? ""}:${tc.name ?? ""}:${JSON.stringify(tc.args ?? {})}`).join("|");
}

function isAiMessage(m: any): boolean {
  if (typeof m._getType === "function" && m._getType() === "ai") return true;
  if (m.lc === 1 && m.type === "constructor" && Array.isArray(m.id) && m.id[m.id.length - 1] === "AIMessage") return true;
  return false;
}

function detectToolLoop(msgs: BaseMessage[]): boolean {
  const fps: string[] = [];
  for (let i = msgs.length - 1; i >= 0 && fps.length < 3; i--) {
    if (!isAiMessage(msgs[i])) continue;
    fps.push(toolFingerprint(msgs[i]));
  }
  return fps.length === 3 && fps[0] === fps[1] && fps[1] === fps[2];
}

/** Run compaction. Caller passes an `llmCall` shim (so the loop can inject
 *  `repairMessageSequence` + abort wiring) plus the budget constants. The
 *  LLM summarises the older half of the conversation; the result is
 *  prepended as a HumanMessage with `kind: "compaction_summary"` so the
 *  checkpoint + reducer recognise it. Returns null on any failure
 *  (rate-limit, loop, summariser empty) — caller treats null as
 *  "skip compaction this turn". */
export async function compactMessages(
  messages: BaseMessage[],
  prompt: string,
  llmCall: (msgs: any[]) => Promise<any>,
  keepRecentTokens: number,
  summaryMaxTokens: number,
  toolOutputTrimChars: number,
  tokenCount: (text: string) => number,
  thresholdTokens: number,
): Promise<BaseMessage[] | null> {
  if (detectToolLoop(messages)) return null;

  // Split: oldest half to summarise, newest half to preserve.
  const half = Math.floor(messages.length / 2);
  const older = messages.slice(0, half);
  const recent = messages.slice(half);

  // Sanitize the older half for the LLM call only — the persisted
  // checkpoint keeps the original shape.
  const { messages: olderSan, removals } = sanitizeToolMessages(older);
  const transcriptText = olderSan
    .map((m: any) => {
      const t = m._getType?.() ?? "unknown";
      const c = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      return `[${t}] ${c}`;
    })
    .join("\n\n");

  let summary = "";
  try {
    const res = await llmCall([
      { role: "system", content: "You are a careful conversation summarizer." },
      { role: "user", content: `${prompt}\n\n---\n\n${transcriptText}` },
    ]);
    summary = stripCompactionMarkers(typeof res.content === "string" ? res.content : String(res.content ?? ""));
  } catch {
    return null;
  }
  if (!summary) return null;
  if (tokenCount(summary) > summaryMaxTokens) {
    summary = summary.slice(0, Math.max(0, summaryMaxTokens * 3)) + "...";
  }

  const summaryMsg = new HumanMessage({
    content: `[summary]\n${summary}`,
    additional_kwargs: { kind: "compaction_summary", before: messages.length, after: recent.length + 1 },
  });

  // Apply the same trimming the loop does after every turn, so the
  // compacted list has the same shape as a normally-trimmed message list.
  let compacted: BaseMessage[] = [summaryMsg, ...recent];
  compacted = stripOldImages(compacted, 1);
  compacted = applyCacheControl(compacted);
  compacted = trimToolOutputs(compacted, toolOutputTrimChars);
  compacted = keepRecentByTokens(compacted, keepRecentTokens);
  // Re-attach the removals so the caller's state update drops the original
  // tool messages from the persisted checkpoint.
  const filtered = [...removals, ...compacted];
  // Preserve ids by including RemoveMessage sentinels for the dropped
  // tool entries (caller writes them via applyMessagesReducer).
  return filtered;
}

void compactionThresholdTokens;
void estimateTokens;
void RemoveMessage;