import type { BaseMessage } from '@langchain/core/messages';
import { HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import type { ProviderTransport } from './base.js';
import { isMediaBlock } from '@/services/session/blobs.js';

/**
 * Anthropic Messages transport — config `api`: "anthropic-messages".
 *
 * @langchain/anthropic rebuilds `tool_use` blocks from `AIMessage.tool_calls`
 * and tolerates its own content blocks, so a session last driven by any other
 * adapter replays cleanly without intervention.
 *
 * Two gaps this transport closes:
 *
 * 1. `applyCacheControl` (`graph/cache.ts`) may mark a message's content as an
 *    array of content blocks so `cache_control` can ride the trailing block.
 *    Anthropic's native API accepts `system` as a content-block array, but
 *    Anthropic-compatible proxies (MiniMax at api.minimaxi.com) do not — they
 *    reject with HTTP 400 "输入不能为空" when system is an array. Port of Hermes
 *    `anthropic_adapter.py:2427 convert_messages_to_anthropic` system-message
 *    handling: always coerce array system content to a plain string. The
 *    prompt-caching cache_control markers live on the last few human/assistant
 *    messages (set by applyCacheControl), which Anthropic + MiniMax both accept.
 *
 * 2. Human content blocks arrive in the canonical OpenAI wire shape
 *    (`image_url` / `video_url` with data URLs — what the frontend sends and
 *    what the checkpoint stores). The Anthropic Messages input schema only
 *    accepts `image` / `video` blocks, and Anthropic-compatible proxies
 *    (MiniMax, kimi-for-coding, doubao, …) reject `image_url` with
 *    "Unsupported Image". Port of Hermes `anthropic_adapter.py`
 *    `_convert_content_part_to_anthropic` (+ the `video_url` → `video` branch
 *    of `auxiliary_client.py _convert_openai_images_to_anthropic`, MiniMax M3
 *    compat) applied to human + tool messages.
 * */
export const anthropicTransport: ProviderTransport = {
  apiMode: 'anthropic-messages',
  prepareMessages(messages) {
    let touched = false;
    const out = messages.map((m: any) => {
      const type = m._getType?.();
      if (type === 'human') {
        const c = m.content;
        if (!Array.isArray(c)) return m;
        const converted = convertHumanContent(c);
        if (converted === undefined) return m;
        // Port of hermes `_convert_user_message` empty guard, media-aware:
        // hermes replaces when ALL text blocks are empty — but that fires on
        // image-only sends too (no text blocks at all), and the frontend
        // deliberately omits the text block for those. Replace only when
        // nothing remains to show: no blocks, or text-only and all empty.
        const blocks = needsEmptyGuard(converted) ? [{ type: 'text', text: '(empty message)' }] : converted;
        touched = true;
        return new HumanMessage({ content: blocks, id: m.id, additional_kwargs: m.additional_kwargs });
      }
      if (type === 'tool') {
        const c = m.content;
        if (!Array.isArray(c)) return m;
        const blocks = contentPartsToAnthropicBlocks(c);
        if (blocks.length === c.length && blocks.every((b, i) => b === c[i])) return m;
        touched = true;
        return new ToolMessage({
          content: blocks,
          id: m.id,
          name: m.name,
          tool_call_id: m.tool_call_id,
          additional_kwargs: m.additional_kwargs,
        });
      }
      if (type !== 'system') return m;
      const c = m.content;
      if (typeof c === 'string') return m;
      if (!Array.isArray(c)) return m;
      // Coerce array content to plain string — Anthropic-native accepts both,
      // but Anthropic-compatible proxies (MiniMax) only accept system as string.
      // cache_control on the system message is NOT a cache breakpoint here;
      // the markers live on the last few human/assistant messages (graph/cache.ts
      // applyCacheControl).
      const text = c
        .filter((b: any) => b?.type === 'text')
        .map((b: any) => b.text)
        .join('\n');
      touched = true;
      return new SystemMessage({ content: text, id: m.id, additional_kwargs: m.additional_kwargs });
    });
    return touched ? out : messages;
  },
};

/** Port of hermes `_image_source_from_openai_url` (anthropic_adapter.py:1700).
 *  data: URL → `{type:"base64", media_type, data}` (media_type from the data:
 *  header, default image/jpeg); anything else → `{type:"url", url}`. */
function imageSourceFromOpenaiUrl(url: string): Record<string, string> {
  const u = String(url ?? '').trim();
  if (!u) return { type: 'url', url: '' };
  if (u.startsWith('data:')) {
    const comma = u.indexOf(',');
    const header = comma < 0 ? u : u.slice(0, comma);
    const data = comma < 0 ? '' : u.slice(comma + 1);
    let mediaType = 'image/jpeg';
    if (header.startsWith('data:')) {
      const mimePart = header.slice('data:'.length).split(';')[0].trim();
      if (mimePart.startsWith('image/')) mediaType = mimePart;
    }
    return { type: 'base64', media_type: mediaType, data };
  }
  return { type: 'url', url: u };
}

/** Port of the `video_url` branch of hermes `auxiliary_client.py`
 *  `_convert_openai_images_to_anthropic` — MiniMax's Anthropic-compatible
 *  endpoint expects a `video` block (M3 only; URL/base64 per its Messages-field
 *  table), not OpenAI's `video_url`. Same source shape as `image`. */
function videoSourceFromOpenaiUrl(url: string): Record<string, string> {
  const u = String(url ?? '').trim();
  if (u.startsWith('data:')) {
    const comma = u.indexOf(',');
    const header = comma < 0 ? u : u.slice(0, comma);
    const data = comma < 0 ? '' : u.slice(comma + 1);
    let mediaType = 'video/mp4';
    const colon = header.indexOf(':');
    const semi = header.indexOf(';');
    if (colon >= 0 && semi >= 0) mediaType = header.slice(colon + 1).split(';')[0];
    return { type: 'base64', media_type: mediaType, data };
  }
  return { type: 'url', url: u };
}

/** Port of hermes `_convert_content_part_to_anthropic` (anthropic_adapter.py:1722).
 *  `input_text`/`text` → text block (whitelisted rebuild so SDK output-only
 *  siblings like `parsed_output` never reach the input schema); `image_url` /
 *  `input_image` → `image`; `video_url` → `video`; anything else passes through
 *  UNCHANGED (same reference — the payload is read-only, no copy needed).
 *  Returns undefined to drop the part. `cache_control` always survives. */
function convertContentPartToAnthropic(part: any): any {
  if (part === null || part === undefined) return undefined;
  if (typeof part === 'string') return { type: 'text', text: part };
  if (typeof part !== 'object') return { type: 'text', text: String(part) };

  const ptype = part.type;
  let block: any;
  if (ptype === 'input_text') {
    block = { type: 'text', text: part.text ?? '' };
  } else if (ptype === 'text') {
    block = { type: 'text', text: part.text ?? '' };
    const cits = part.citations;
    if (Array.isArray(cits) && cits.length > 0) block.citations = cits;
  } else if (ptype === 'image_url' || ptype === 'input_image') {
    const imageValue = part.image_url ?? {};
    const url = imageValue && typeof imageValue === 'object' ? String(imageValue.url ?? '') : String(imageValue ?? '');
    block = { type: 'image', source: imageSourceFromOpenaiUrl(url) };
  } else if (ptype === 'video_url') {
    const url = (part.video_url ?? {}).url ?? '';
    block = { type: 'video', source: videoSourceFromOpenaiUrl(String(url)) };
  } else {
    return part;
  }
  if (part.cache_control && typeof part.cache_control === 'object') {
    block.cache_control = { ...part.cache_control };
  }
  return block;
}

/** Convert a human message's content array. Returns the new array only when
 *  at least one block was converted or dropped — undefined when untouched so
 *  the hot path allocates nothing (base.ts contract). */
function convertHumanContent(content: any[]): any[] | undefined {
  let changed = false;
  const out: any[] = [];
  for (const part of content) {
    const block = convertContentPartToAnthropic(part);
    if (block === undefined) {
      changed = true;
      continue;
    }
    if (block === part) {
      out.push(part);
      continue;
    }
    changed = true;
    out.push(block);
  }
  return changed ? out : undefined;
}

/** True when the converted blocks hold nothing a model can act on: empty
 *  array, or text-only blocks that are all empty/whitespace. Media blocks
 *  (image/video/audio) count as content even without accompanying text. */
function needsEmptyGuard(blocks: any[]): boolean {
  if (blocks.length === 0) return true;
  if (blocks.some((b) => b && typeof b === 'object' && isMediaBlock(b))) return false;
  return blocks.every((b) => !b || typeof b !== 'object' || b.type !== 'text' || !String(b.text ?? '').trim());
}

/** Port of hermes `_content_parts_to_anthropic_blocks` (anthropic_adapter.py:1832):
 *  tool-message inner blocks → the types Anthropic `tool_result` accepts —
 *  non-empty text + image only; everything else is dropped. Parts already in
 *  an accepted shape are kept by reference. */
function contentPartsToAnthropicBlocks(parts: any[]): any[] {
  const out: any[] = [];
  for (const part of parts) {
    const block = convertContentPartToAnthropic(part);
    if (!block) continue;
    if (block.type === 'text') {
      if (typeof block.text === 'string' && block.text) out.push(block);
    } else if (block.type === 'image') {
      if (block.source && typeof block.source === 'object') out.push(block);
    }
  }
  return out;
}
