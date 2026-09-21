/** Streaming outbound for editable platforms — turns the agent bridge's
 *  content deltas into a throttled progressive edit of one platform message.
 *  The first delta creates the message (adapter send), later flushes edit it
 *  in place (adapter editMessage); the final frame forces a closing edit.
 *  Any edit failure silently collapses to the ordinary single send so a reply
 *  is never lost. A platform whose send endpoint has no message-edit API
 *  (qqbot, weixin, wecom, dingtalk, webhook) simply never streams — finalize
 *  no-ops and the caller returns the full reply for the normal send path.
 *
 *  One assistant segment is one message: an empty delta breaks them (Hermes
 *  `on_delta(None)`, fired while a tool call runs), so a preamble and the answer
 *  after it keep their own language and markdown instead of being glued. */
import type { BasePlatformAdapter } from './base-adapter.js'

/** Min interval between two edits, and min accumulated delta since the last
 *  edit (~32 tokens) — whichever hits first triggers a flush. */
const EDIT_MIN_INTERVAL_MS = 1500
const EDIT_MIN_DELTA_CHARS = 128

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
}

export interface StreamedReply {
  /** Feed one content delta. An EMPTY delta is the segment break: the message
   *  streamed so far is sealed and the next delta opens a new one. */
  onDelta: (delta: string) => void
  /** Force the closing edit once the turn is over. Returns true when the sink
   *  delivered the reply — every segment is on screen — and false hands
   *  delivery back to the caller's ordinary send. */
  finalize: () => Promise<boolean>
}

/** Progressive-edit sink for one reply in one chat. `kind` is the adapter type
 *  (reply caps are per type), `instanceId` is the instance the adapter
 *  registry is keyed by, and `strip` is what the platform should SHOW for a
 *  SETTLED message — the caller's media extraction, which turned the
 *  references it matched into attachments of their own, so a settled message
 *  must not keep the reference as well. Live previews stream the raw text. */
export function createStreamedReply(
  kind: string,
  instanceId: string,
  chatId: string,
  getAdapter: (id: string) => BasePlatformAdapter | undefined,
  strip?: (text: string) => string,
): StreamedReply {
  const cap = CAPS[kind] ?? 4096
  let buffer = '' // the segment being streamed right now
  let messageId: string | undefined
  let lastEditAt = 0
  let lastEditLen = 0
  let lastText = '' // text currently shown by the live message
  let collapsed = false // an edit failed → stay on the single-send path
  let sealed = false // a segment is on screen and closed
  let tail: Promise<unknown> = Promise.resolve() // flushes chain here, in order

  /** Put one segment's text on screen — creating the message on the first
   *  write, editing it after. False means nothing landed (no edit seam, or the
   *  write failed); the caller keeps the text for the ordinary send. */
  /** What the platform shows for a settled segment. */
  const settled = (text: string): string => (strip ? strip(text) : text)

  const edit = async (text: string, finalize: boolean): Promise<boolean> => {
    const adapter = getAdapter(instanceId)
    if (!adapter?.editMessage) return false
    const body = (finalize ? settled(text) : text).slice(0, cap)
    if (!messageId) {
      // A preview is one message the sink keeps editing, so it is flagged as
      // such: an adapter that rewrites the text (markdown → native) must not
      // split it, or the edits would land on the wrong message. A segment
      // sealed at creation is never edited again, so it takes the final flag
      // instead — the adapter formats it the way it formats any reply.
      const sent = await adapter.send(chatId, body, undefined, finalize ? { finalize: true } : { preview: true })
      if (!sent.success || !sent.messageId) return false
      messageId = sent.messageId
      return true
    }
    // An identical edit is an API error, not a change — but a closing edit is
    // never identical: it rewrites the payload the way the adapter's own send
    // would (plain preview text → markdown / native), so it must go out.
    if (body === lastText && !finalize) return true
    try {
      return (await adapter.editMessage(chatId, messageId, body, finalize ? { finalize: true } : undefined)).success
    } catch {
      return false
    }
  }

  /** Update the live message with the text streamed so far. The text is
   *  captured where the flush is scheduled: the write runs later, and a segment
   *  break landing in between must not move the boundary it was written for. */
  const flush = async (text: string): Promise<void> => {
    if (collapsed) return
    if (!(await edit(text, false))) {
      // Live preview lost (or never created): keep the text, stop writing —
      // finalize hands the full reply back for the ordinary send.
      collapsed = true
      messageId = undefined
      return
    }
    lastText = text.slice(0, cap)
    lastEditLen = text.length
  }

  /** Seal the segment streamed so far as a message of its own and leave the
   *  sink ready to open the next one (Hermes `_reset_segment_state`). A sink
   *  with no live message has nothing on screen, so it keeps accumulating
   *  instead (Hermes `__no_edit__`) — the caller sends the whole reply once. */
  const seal = (): void => {
    if (collapsed || !buffer.trim()) return
    const segment = buffer
    buffer = ''
    lastText = ''
    lastEditLen = 0
    tail = tail
      .then(async () => {
        if (collapsed) return
        if (!(await edit(segment, true))) {
          // The seal failed: keep the text and stop writing, so finalize hands
          // the full reply back for the ordinary send.
          collapsed = true
          messageId = undefined
          return
        }
        sealed = true
        messageId = undefined
        // A segment over the cap keeps its slice in the sealed message and the
        // rest follows as ordinary messages (lossless).
        const whole = settled(segment)
        if (whole.length > cap) await getAdapter(instanceId)?.send(chatId, whole.slice(cap))
      })
      .catch(() => undefined)
  }

  return {
    onDelta: (delta) => {
      if (collapsed) return
      if (!delta) {
        seal()
        return
      }
      buffer += delta
      const due =
        Date.now() - lastEditAt >= EDIT_MIN_INTERVAL_MS || buffer.length - lastEditLen >= EDIT_MIN_DELTA_CHARS
      if (due) {
        lastEditAt = Date.now()
        const text = buffer
        tail = tail.then(() => flush(text)).catch(() => undefined)
      }
    },
    finalize: async () => {
      // Await the pending writes first so they land in order.
      await tail
      if (collapsed) return false
      const shown = settled(buffer)
      if (messageId) {
        // Over the cap: close the segment with its slice and chunk the rest as
        // ordinary messages (lossless); within the cap one closing edit ends it.
        const closing = shown.slice(0, cap)
        // A segment that was ALL media settles to nothing, and an empty edit is
        // an API error everywhere — reporting it as a failed write would send
        // the whole reply a second time below. The preview stands as streamed.
        if (closing.trim() && !(await edit(closing, true))) return false
        if (shown.length > cap) await getAdapter(instanceId)?.send(chatId, shown.slice(cap))
        return true
      }
      // A closing segment still inside the throttle window has no message of
      // its own: sent here rather than dropped, since the caller only owns
      // replies nothing was streamed for (Hermes `elif not self._already_sent`).
      if (!sealed || !shown.trim()) return sealed
      return (await getAdapter(instanceId)?.send(chatId, shown))?.success === true
    },
  }
}
