/** Streaming outbound for editable platforms — turns the agent bridge's
 *  content deltas into a throttled progressive edit of one platform message.
 *  The first delta creates the message (adapter send), later flushes edit it
 *  in place (adapter editMessage); the final frame forces a closing edit.
 *  Any edit failure silently collapses to the ordinary single send so a reply
 *  is never lost. Platforms without editMessage (qqbot/weixin/wecom/dingtalk,
 *  feishu's card-only patch API) simply never stream — finalize no-ops and the
 *  caller returns the full reply for the normal send path. */
import type { getAdapter } from './index.js';

/** Min interval between two edits, and min accumulated delta since the last
 *  edit (~32 tokens) — whichever hits first triggers a flush. */
const EDIT_MIN_INTERVAL_MS = 1500;
const EDIT_MIN_DELTA_CHARS = 128;

/** Platform reply-length caps (same limits the adapters chunk at). */
const CAPS: Record<string, number> = { telegram: 4096, discord: 2000 };

export interface StreamedReply {
  onDelta: (delta: string) => void;
  /** Force the closing edit once the turn's full text is known. Returns true
   *  when the progressive message is live (reply already delivered); false
   *  hands delivery back to the caller's ordinary send. */
  finalize: (fullText: string) => Promise<boolean>;
}

/** Progressive-edit sink for one reply in one chat. */
export function createStreamedReply(platform: string, chatId: string, getAdapter: typeof getAdapter): StreamedReply {
  const cap = CAPS[platform] ?? 4096;
  let buffer = '';
  let messageId: string | undefined;
  let lastEditAt = 0;
  let lastEditLen = 0;
  let collapsed = false; // an edit failed → stay on the single-send path

  const edit = async (text: string): Promise<boolean> => {
    const adapter = getAdapter(platform);
    if (!adapter?.editMessage) return false;
    if (!messageId) {
      const sent = await adapter.send(chatId, text.slice(0, cap));
      if (!sent.success || !sent.messageId) return false;
      messageId = sent.messageId;
      return true;
    }
    try {
      const res = await adapter.editMessage(chatId, messageId, text.slice(0, cap));
      if (!res.success) return false;
      return true;
    } catch {
      return false;
    }
  };

  const flush = async (): Promise<void> => {
    if (collapsed || !buffer.trim()) return;
    const ok = await edit(buffer);
    if (!ok) {
      // Live preview lost (or never created): keep the text, stop editing —
      // finalize hands the full reply back for the ordinary send.
      collapsed = true;
      messageId = undefined;
      return;
    }
    lastEditAt = Date.now();
    lastEditLen = buffer.length;
  };

  return {
    onDelta: (delta) => {
      if (collapsed) return;
      buffer += delta;
      const due = Date.now() - lastEditAt >= EDIT_MIN_INTERVAL_MS || buffer.length - lastEditLen >= EDIT_MIN_DELTA_CHARS;
      if (due) void flush();
    },
    finalize: async (fullText) => {
      // Await the pending flush first so edits land in order.
      if (!collapsed && messageId) await flush();
      if (collapsed || !messageId || !fullText.trim()) return false;
      if (fullText.length <= cap) {
        return edit(fullText);
      }
      // Over the cap: close the preview with its slice and chunk the rest as
      // ordinary messages (lossless).
      await edit(fullText.slice(0, cap));
      const adapter = getAdapter(platform);
      await adapter?.send(chatId, fullText.slice(cap));
      return true;
    },
  };
}
