import type { BaseMessage } from "@langchain/core/messages";
import { SystemMessage } from "@langchain/core/messages";
import type { ProviderTransport } from "./base.js";

/**
 * Anthropic Messages transport — config `api`: "anthropic-messages".
 *
 * @langchain/anthropic rebuilds `tool_use` blocks from `AIMessage.tool_calls`
 * and tolerates its own content blocks, so a session last driven by any other
 * adapter replays cleanly without intervention.
 *
 * One gap: `applyCacheControl` (nodes.ts:400) may mark the system message's
 * content as an array of content blocks so `cache_control` can ride the
 * trailing block. Anthropic's native API accepts `system` as a content-block
 * array, but Anthropic-compatible proxies (MiniMax at api.minimaxi.com) do
 * not — they reject with HTTP 400 "输入不能为空" when system is an array.
 *
 * Port of Hermes `anthropic_adapter.py:2427 convert_messages_to_anthropic`
 * system-message handling: always coerce array system content to a plain
 * string. The prompt-caching cache_control marker lives on the last human
 * message (set by applyCacheControl), which Anthropic + MiniMax both accept.
 * */
export const anthropicTransport: ProviderTransport = {
  apiMode: "anthropic-messages",
  prepareMessages(messages) {
    let touched = false;
    const out = messages.map((m: any) => {
      if (m._getType?.() !== "system") return m;
      const c = m.content;
      if (typeof c === "string") return m;
      if (!Array.isArray(c)) return m;
      // Coerce array content to plain string — Anthropic-native accepts both,
      // but Anthropic-compatible proxies (MiniMax) only accept system as string.
      // cache_control on the system message is NOT the primary cache breakpoint;
      // that lives on the last human message (nodes.ts applyCacheControl).
      const text = c.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n");
      touched = true;
      return new SystemMessage({ content: text, id: m.id, additional_kwargs: m.additional_kwargs });
    });
    return touched ? out : messages;
  },
};
