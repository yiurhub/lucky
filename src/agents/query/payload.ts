/** Payload preparation (callModel's body, no LLM call):
 *  enforce a single leading system message, repair tool-call pairing,
 *  mark Anthropic cache breakpoints, strip old image blocks, then
 *  ephemerally inject memory recall + UserPromptSubmit hook output into
 *  the latest human turn (state is never mutated — the clone lives only
 *  for this call). */
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { ensureSystemFirst, sanitizeToolMessages, applyCacheControl, stripOldImages, estimateTokens, getMsgType, extractText } from "../graph/index.js";
import type { LoopContext } from "./types.js";
import type { AgentStateType } from "../core/state.js";

export interface PreparedPayload {
  messagesForLLM: BaseMessage[];
  safeMessages: BaseMessage[];
  orphanRemovals: BaseMessage[];
  inputTokens: number;
}

export async function preparePayload(state: AgentStateType, ctx: LoopContext): Promise<PreparedPayload> {
  const rawMsgs: BaseMessage[] = Array.isArray(state.messages) ? state.messages : [];
  const ordered = ensureSystemFirst(rawMsgs);
  const { messages: safeMessages, removals: orphanRemovals } = sanitizeToolMessages(ordered);
  const cached = applyCacheControl(safeMessages);
  const slimmed = stripOldImages(cached, 1);
  const inputTokens = estimateTokens(safeMessages);

  const head = slimmed.length > 0 ? [slimmed[0]] : [];
  const tailSafe = (slimmed.length > 1 ? slimmed.slice(1) : []).filter((m) => getMsgType(m) !== "system");
  let messagesForLLM = [...head, ...tailSafe];

  try {
    let hi = -1;
    for (let i = messagesForLLM.length - 1; i >= 0; i--) {
      if (getMsgType(messagesForLLM[i]) === "human") { hi = i; break; }
    }
    if (hi >= 0) {
      const m0 = messagesForLLM[hi] as any;
      const q = extractText(m0.content);
      if (q) {
        let blocked: string | undefined;
        let extra: string | undefined;
        try {
          const { hasHooks, runHooks } = await import("@/services/plugins/hooks.js");
          if (hasHooks("UserPromptSubmit")) {
            const hr = await runHooks({ sessionId: state.sessionId, event: "UserPromptSubmit", prompt: q });
            blocked = hr.block;
            if (!blocked && hr.feedback.length) extra = hr.feedback.join("\n\n");
          }
        } catch {}
        if (blocked) {
          messagesForLLM = messagesForLLM.slice();
          messagesForLLM[hi] = new HumanMessage({ content: `[Your message was blocked by a hook: ${blocked}]`, additional_kwargs: m0.additional_kwargs });
        } else {
          let memoryBlock = "";
          try {
            const { firePrefetch } = await import("@/services/providers/memory/hooks.js");
            const { block } = await firePrefetch({ sessionId: state.sessionId }, q);
            memoryBlock = block ?? "";
          } catch {}
          const additions = [extra, memoryBlock].filter(Boolean).join("\n\n");
          if (additions) {
            const base = typeof m0.content === "string" ? `${m0.content}\n\n${additions}`
              : Array.isArray(m0.content) ? [...m0.content, { type: "text", text: additions }] : additions;
            messagesForLLM = messagesForLLM.slice();
            messagesForLLM[hi] = new HumanMessage({ content: base, additional_kwargs: m0.additional_kwargs });
          }
        }
      }
    }
  } catch {}

  return { messagesForLLM, safeMessages, orphanRemovals, inputTokens };
}