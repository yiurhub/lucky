import { fetchEventSource } from '@microsoft/fetch-event-source';
import type { AskUserQuestionAnswerItem } from '@shared/ask-config';
import { classifyErrorMessage, type ErrorCode } from '../utils/error-codes';
import { friendlyErrorMessage, getApiBaseUrl, getSessionId } from './base';

/**
 * One chat turn over SSE. `resume` continues a paused turn after the
 * user picked an ask option or approved/denied a tool.
 */
export interface ChatRequest {
  message?: string;
  resume?: {
    approved?: boolean;
    behavior?: 'allow' | 'deny';
    option?: 'accept-once' | 'accept-session' | 'reject';
    destination?: 'userSettings' | 'projectSettings' | 'localSettings' | 'session';
    selected?: number;
    custom?: string;
    feedback?: string;
    /** dsh-user-questions answer items (id-keyed), forwarded verbatim
     *  from the ask window. An empty array is the cancel path; without
     *  this the backend ask resolves with "(no answer)". */
    answers?: AskUserQuestionAnswerItem[];
  };
  tools?: unknown[];
  system?: string;
  signal?: AbortSignal;
  /** Target session id. Defaults to the active session from settings; pass
   *  an explicit one when the caller is addressing a non-active session
   *  (e.g. the agent-panel's per-agent thread — each agent owns its own
   *  sessionId, but only one is "active" in settings at any time). The chat
   *  route honours the body's sessionId verbatim, so this is the single
   *  knob that lets a non-pet surface stream into a specific session
   *  without toggling the global active session. */
  sessionId?: string;
}

/** Deliver a verdict to a parked INLINE turn (subagent / cron / task /
 *  background) that has no stream to consume. `resumeTurn` on the backend
 *  resolves the parked driver and returns `[resumed]`; the run continues in
 *  the background. Non-streaming on purpose — there is no continuation stream
 *  to read. */
export async function resumeParkedTurn(sessionId: string, resume: ChatRequest['resume']): Promise<void> {
  const base = await getApiBaseUrl();
  try {
    await fetch(`${base}/api/v1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, resume, stream: false }),
    });
  } catch {
    // Best-effort — an unreachable backend leaves the parked turn to its
    // server-side approval timeout rather than hanging the UI.
  }
}

/** One-shot side question (upstream `/btw` parity) — a non-streaming chat turn
 *  to a scratch session whose answer never enters the active thread. The
 *  scratch session keeps the side Q&A out of the main conversation's context. */
export async function askSideQuestion(question: string, scratchSessionId: string): Promise<string> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: scratchSessionId, message: question, stream: false }),
  });
  if (!res.ok) throw new Error(`side question ${res.status}`);
  const body = (await res.json()) as { response?: string };
  return body.response ?? '';
}

/** Forward one mirror event to the agents window via main (pet → agents,
 *  display-only, one-way). No-op when the preload bridge is absent, and main
 *  drops it when no agents window is open — so in pet-only mode this is a
 *  cheap no-op on every chunk. */
function forwardMirror(sessionId: string, event: unknown): void {
  if (typeof window === 'undefined' || !window.lucky?.chat) return;
  try {
    window.lucky.chat.forwardChunk(sessionId, event);
  } catch {
    /* bridge absent — pet-only mode, mirror is a no-op */
  }
}

export async function streamChat(
  req: ChatRequest,
  onToken: (t: string) => void,
  onError: (e: Error) => void,
  onControl?: (chunk: unknown) => void
): Promise<void> {
  const base = await getApiBaseUrl();
  const sid = req.sessionId ?? (await getSessionId());
  // Mirror this turn into the agents window. The user bubble is forwarded
  // first (so the mirror shows the prompt above the reply), then each raw SSE
  // chunk in arrival order, then a terminal end/error event. The raw chunk is
  // the same object the backend emits on /api/v1/chat, so the agents side
  // re-runs its own dispatch (dispatchAgentChunk) — zero shape translation.
  if (req.message && !req.resume) forwardMirror(sid, { userMessage: req.message });
  const body: Record<string, unknown> = {
    sessionId: sid,
    message: req.message ?? '',
    stream: true,
    tools: req.tools ?? [],
  };
  if (req.system) body.system = req.system;
  if (req.resume) body.resume = req.resume;
  try {
    await fetchEventSource(`${base}/api/v1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: req.signal,
      onmessage(ev) {
        if (ev.data === '[DONE]') return;
        try {
          // The wire is now the upstream IResponseMessage vocabulary — every
          // frame rides through onControl (content / tool_group / permission /
          // ask / finish / tips / …). `error` frames throw so the caller's
          // onError toast fires.
          const obj = JSON.parse(ev.data) as {
            type?: string;
            data?: unknown;
            error?: unknown;
          };
          forwardMirror(sid, { chunk: obj });
          if (obj.type === 'error') {
            const d = obj.data as { content?: string } | undefined;
            const friendly = friendlyErrorMessage({ message: d?.content ?? 'error' });
            const err = new Error(friendly) as Error & { code?: ErrorCode };
            err.code = classifyErrorMessage(friendly);
            throw err;
          }
          // Bare error envelope (schema-rejection path writes {error, details}
          // with no type) — same toast routing as a typed error frame.
          if (typeof obj.error === 'string' && obj.error) throw new Error(obj.error);
          onControl?.(obj);
        } catch (e) {
          if (e instanceof Error) onError(e);
        }
      },
      onerror(err) {
        // Stop the fetchEventSource built-in retry and let the caller's
        // onError toast fire; without this the renderer hangs.
        const e = err instanceof Error ? err : new Error(String(err));
        onError(e);
        throw e;
      },
    });
    forwardMirror(sid, { end: true });
  } catch (e) {
    forwardMirror(sid, { error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
