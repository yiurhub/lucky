/** Streaming outbound for editable platforms — turns the agent bridge's
 *  content deltas into a throttled progressive edit of one platform message.
 *  The first delta creates the message (adapter send), later flushes edit it
 *  in place (adapter editMessage); the final frame forces a closing edit.
 *  Any edit failure silently collapses to the ordinary single send so a reply
 *  is never lost. A platform whose send endpoint has no message-edit API
 *  (qqbot, weixin, wecom, dingtalk, webhook) simply never streams — finalize
 *  no-ops and the caller returns the full reply for the normal send path. */
import type { BasePlatformAdapter } from './base-adapter.js';

/** Min interval between two edits, and min accumulated delta since the last
 *  edit (~32 tokens) — whichever hits first triggers a flush. */
const EDIT_MIN_INTERVAL_MS = 1500;
const EDIT_MIN_DELTA_CHARS = 128;

/** Platform reply-length caps (same limits the adapters chunk at). Only
 *  progressive-edit platforms reach a slice — the rest degrade to a single
 *  send before any cap applies; entries without an edit seam today mirror
 *  the adapters' own send-side limits for when one appears. */
const CAPS: Record<string, number> = {
  telegram: 4096,
  discord: 2000,
  feishu: 8000,
  qqbot: 4000,
  wecom: 4000,
  dingtalk: 20000,
  weixin: 2000,
};

export interface StreamedReply {
  onDelta: (delta: string) => void;
  /** Force the closing edit once the turn's full text is known. Returns true
   *  when the progressive message is live (reply already delivered); false
   *  hands delivery back to the caller's ordinary send. */
  finalize: (fullText: string) => Promise<boolean>;
}

/** Progressive-edit sink for one reply in one chat. `kind` is the adapter type
 *  (reply caps are per type), `instanceId` is the instance the adapter
 *  registry is keyed by. */
export function createStreamedReply(
  kind: string,
  instanceId: string,
  chatId: string,
  getAdapter: (id: string) => BasePlatformAdapter | undefined
): StreamedReply {
  const cap = CAPS[kind] ?? 4096;
  let buffer = '';
  let messageId: string | undefined;
  let lastEditAt = 0;
  let lastEditLen = 0;
  let lastText = ''; // text currently shown by the live message
  let collapsed = false; // an edit failed → stay on the single-send path
  let tail: Promise<unknown> = Promise.resolve(); // flushes chain here, in order

  const edit = async (text: string, finalize = false): Promise<boolean> => {
    const adapter = getAdapter(instanceId);
    if (!adapter?.editMessage) return false;
    if (!messageId) {
      // A preview is one message the sink keeps editing, so it is flagged as
      // such: an adapter that rewrites the text (markdown → native) must not
      // split it, or the edits would land on the wrong message.
      const sent = await adapter.send(chatId, text.slice(0, cap), undefined, { preview: true });
      if (!sent.success || !sent.messageId) return false;
      messageId = sent.messageId;
      return true;
    }
    if (text === lastText) return true; // an identical edit is an API error, not a change
    try {
      // The closing edit is flagged so an adapter that formats its replies
      // renders the finished text the same way its own send would.
      const res = await adapter.editMessage(
        chatId,
        messageId,
        text.slice(0, cap),
        finalize ? { finalize: true } : undefined
      );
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
    lastText = buffer.slice(0, cap);
  };

  return {
    onDelta: (delta) => {
      if (collapsed) return;
      buffer += delta;
      const due =
        Date.now() - lastEditAt >= EDIT_MIN_INTERVAL_MS || buffer.length - lastEditLen >= EDIT_MIN_DELTA_CHARS;
      if (due) tail = tail.then(flush).catch(() => undefined);
    },
    finalize: async (fullText) => {
      // Await the pending flush first so edits land in order.
      await tail;
      if (!collapsed && messageId) await flush();
      if (collapsed || !messageId || !fullText.trim()) return false;
      if (fullText === lastText) return true; // the preview already shows the whole reply
      // Over the cap: close the preview with its slice and chunk the rest as
      // ordinary messages (lossless); within the cap one closing edit ends it.
      const closing = fullText.slice(0, cap);
      if (!(await edit(closing, true))) return false;
      lastText = closing;
      if (fullText.length > cap) await getAdapter(instanceId)?.send(chatId, fullText.slice(cap));
      return true;
    },
  };
}
