import type { BaseMessage } from "@langchain/core/messages";
import type { ProviderTransport } from "./base.js";

/**
 * OpenAI-compatible transport — config `api` values routed through
 * ChatOpenAI ("openai", "openai-responses", "ollama", …).
 *
 * @langchain/openai's message converter has two paths. The legacy one emits
 * a message's raw `content` blocks verbatim, so an Anthropic-origin
 * `tool_use` block — or a typeless streaming fragment left in a prior turn's
 * AIMessageChunk — reaches the wire and the provider rejects it
 * (`400 messages[N].content[M].type`). The STANDARD path, selected
 * per-message by `response_metadata.output_version === "v1"`, normalizes
 * blocks through the canonical content-block layer and keeps only valid
 * parts. We opt every array-content message into that path. There is no
 * hand-rolled block-type whitelist here: the filter is LangChain's own, and
 * tool calls survive in `AIMessage.tool_calls`, which both adapters rebuild
 * `tool_use` from — so nothing is lost.
 */
const STANDARD_OUTPUT_VERSION = "v1";

/** Return a CLONE of `m` opted into LangChain's standard converter path.
 *  The clone preserves the message's prototype (so the converter's
 *  AIMessage.isInstance check and the `contentBlocks` getter still resolve)
 *  and all own fields, merging only the version flag into
 *  `response_metadata`. The original checkpoint object is never touched. */
function withStandardPath(m: BaseMessage): BaseMessage {
  const raw = m as any;
  return Object.assign(Object.create(Object.getPrototypeOf(m)), m, {
    response_metadata: { ...(raw.response_metadata ?? {}), output_version: STANDARD_OUTPUT_VERSION },
  }) as BaseMessage;
}

export const openaiTransport: ProviderTransport = {
  apiMode: "openai",
  prepareMessages(messages: BaseMessage[]): BaseMessage[] {
    let touched = false;
    const out = messages.map((m) => {
      const raw = m as any;
      // Only array content can carry provider-specific / malformed blocks;
      // string content converts correctly on either path, so skip the clone.
      if (Array.isArray(raw.content) && raw.response_metadata?.output_version !== STANDARD_OUTPUT_VERSION) {
        touched = true;
        return withStandardPath(m);
      }
      return m;
    });
    return touched ? out : messages;
  },
};
