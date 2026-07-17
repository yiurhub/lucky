import type { BaseMessage } from "@langchain/core/messages";
import type { ProviderTransport } from "./base.js";

/**
 * Anthropic Messages transport — config `api`: "anthropic-messages".
 *
 * No message prep is required: @langchain/anthropic rebuilds `tool_use`
 * blocks from `AIMessage.tool_calls` and tolerates its own content blocks,
 * so a session last driven by any other adapter replays cleanly without
 * intervention. Returning the input unchanged keeps the callModel path
 * provider-agnostic — it always asks the resolved transport to prepare
 * messages, whatever the family.
 */
export const anthropicTransport: ProviderTransport = {
  apiMode: "anthropic-messages",
  prepareMessages: (messages) => messages,
};
