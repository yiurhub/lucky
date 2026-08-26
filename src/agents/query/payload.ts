/** Payload preparation (callModel's body, no LLM call):
 *  enforce a single leading system message, repair tool-call pairing,
 *  mark Anthropic cache breakpoints, strip old image blocks, then
 *  ephemerally inject memory recall + UserPromptSubmit hook output into
 *  the latest human turn (state is never mutated — the clone lives only
 *  for this call). */
import { type BaseMessage } from '@langchain/core/messages';
import {
  ensureSystemFirst,
  sanitizeToolMessages,
  applyCacheControl,
  stripOldImages,
  estimateTokens,
  getMsgType,
} from '../graph/index.js';
import type { LoopContext } from './types.js';
import type { AgentStateType } from '../core/state.js';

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
  const tailSafe = (slimmed.length > 1 ? slimmed.slice(1) : []).filter((m) => getMsgType(m) !== 'system');
  const messagesForLLM = [...head, ...tailSafe];

  return { messagesForLLM, safeMessages, orphanRemovals, inputTokens };
}
