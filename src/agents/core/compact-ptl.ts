/** CC `compactConversation` prompt-too-long retry (compact.ts:449-491) —
 *  the summariser request itself can hit the provider's prompt-too-long
 *  limit before the main turn ever does. CC detects the error signature
 *  (either the provider rejects, or a weak model returns the error text as
 *  its "summary"), truncates the OLDEST serialized turns, and retries up to
 *  MAX_PTL_RETRIES times before giving up (callers then take the static
 *  fallback). CC truncates whole API-round groups (`truncateHeadForPTLRetry`);
 *  lucky truncates whole serialized turns on the same rule. */

const MAX_PTL_RETRIES = 3;

/** CC `PROMPT_TOO_LONG_ERROR_MESSAGE`-class signatures, plus the provider
 *  rejection texts (LangChain throws instead of returning them). */
function isPTLSignal(text: string): boolean {
  return /prompt\s*(is\s*)?too\s+long|too\s+many\s+tokens|maximum\s+context|context\s+length\s+(exceed|too)|reduce\s+(the\s+)?length|input\s+length\s+too\s+long/i.test(
    text
  );
}

/** Drop the oldest ~1/3 of serialized turns from the summariser user
 *  message. The prompt + separator stay intact; the serialized body is cut
 *  on `[USER]:`/`[ASSISTANT]:`/`[TOOL RESULT …]` turn boundaries (the
 *  serializeForSummary vocabulary), falling back to a raw char cut when no
 *  turn marker is found. */
function truncateOldestTurns(content: string): string {
  const markerIdx = content.indexOf('\n\n---\n\n');
  if (markerIdx < 0) {
    // No separator — the whole content is the payload: cut a third.
    return content.slice(Math.floor(content.length / 3));
  }
  const head = content.slice(0, markerIdx + 6);
  const body = content.slice(markerIdx + 6);
  const turns = body.split(/(?=^\[(?:USER|ASSISTANT|TOOL RESULT)\])/gm).filter((t) => t.trim().length > 0);
  if (turns.length <= 1) {
    return head + body.slice(Math.floor(body.length / 3));
  }
  const drop = Math.max(1, Math.ceil(turns.length / 3));
  return head + turns.slice(drop).join('');
}

/** Invoke the summariser with CC's PTL retry ladder. `messages` are the
 *  role-dict list compactMessages passes to its llmCall ([system, user]);
 *  retries shrink the user payload's oldest turns. */
export async function invokeWithPTLRetry(messages: any[], invoke: (m: any[]) => Promise<any>): Promise<any> {
  let current = messages;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await invoke(current);
      const text = typeof res?.content === 'string' ? res.content : String(res?.content ?? '');
      if (attempt < MAX_PTL_RETRIES && isPTLSignal(text)) {
        current = truncate(current);
        continue;
      }
      return res;
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      if (attempt < MAX_PTL_RETRIES && isPTLSignal(msg)) {
        current = truncate(current);
        continue;
      }
      throw e;
    }
  }
}

function truncate(messages: any[]): any[] {
  const last = messages[messages.length - 1];
  if (!last || typeof last.content !== 'string') return messages;
  return [...messages.slice(0, -1), { ...last, content: truncateOldestTurns(last.content) }];
}
