/** Bridge lucky approval/ask parks into the dsh interaction waterfall.
 *
 *  Attribution is single-channel (requirement 六.2): a park belongs to
 *  exactly one surface. Lucky-originated sessions route by the config knob —
 *  surface="window" uses ONLY the OS popup channel (no dsh submission is
 *  made at all); surface="inline" uses ONLY the dsh card. dsh-native
 *  sessions (upstream loop) never open an OS popup; any park that reaches
 *  this module for one is routed inline-only. The former OS-vs-dsh race and
 *  its settle-once bookkeeping are gone because the channels no longer
 *  overlap.
 *
 *  All dsh-side failures are contained — a broken interaction bridge never
 *  blocks the OS popup channel. */
import type { Context } from '@deepseek-ai/cordis';
import type { CallId } from '@deepseek-ai/dsh-llm';
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval';
import { getDshContext, isDshHostReady } from './host.js';
import { getDshSession } from './loop.js';
import logger from '../utils/logger.js';
import type { ApprovalEntry } from '../agents/coordinator/types.js';
import type { ResumeValue } from '../agents/query/types.js';

const log = logger('dsh-interaction');

/** Submit one tool approval into the dsh approval waterfall and wait for the
 *  outcome. Resolves when any answerer claims the request, when the request
 *  signal aborts, or when the waterfall fails closed.
 *
 *  Returns null when the dsh host is not ready or the session has no dsh twin
 *  (caller treats null as "dsh channel unavailable"). */
export async function dshSubmitApproval(
  sid: string,
  entry: ApprovalEntry,
  signal: AbortSignal
): Promise<ApprovalOutcome | null> {
  if (!isDshHostReady()) return null;
  const session = getDshSession(sid);
  if (!session) return null;
  try {
    const ctx = await getDshContext();
    const approval = (ctx as { approval?: { request: (req: any) => Promise<ApprovalOutcome> } }).approval;
    if (!approval) return null;

    // Find the LuckyAgent for this session — approval.request requires an Agent
    const agents = (ctx as { agents?: any }).agents;
    const agent = agents?.get?.(sid);
    if (!agent) return null;

    const outcome = await approval.request({
      agent,
      toolName: entry.toolName,
      callId: entry.toolCallId as CallId,
      reason: entry.reason || undefined,
      signal,
    });
    return outcome;
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid, tool: entry.toolName }, 'dsh approval bridge failed');
    return null;
  }
}

/** Submit one user question into the dsh user-questions service and wait for
 *  the answer. Returns null when the dsh host is not ready, no provider is
 *  registered, or the call throws. */
export async function dshSubmitAsk(
  sid: string,
  questions: Array<{ id?: string; question: string; options?: Array<{ label: string; value: string }> }>,
  signal: AbortSignal
): Promise<AskUserQuestionAnswer | null> {
  if (!isDshHostReady()) return null;
  const session = getDshSession(sid);
  if (!session) return null;
  try {
    const ctx = await getDshContext();
    const userQuestions = (ctx as { userQuestions?: { ask: (req: any) => Promise<AskUserQuestionAnswer> } })
      .userQuestions;
    if (!userQuestions) return null;

    const agents = (ctx as { agents?: any }).agents;
    const agent = agents?.get?.(sid);

    // Key each item by its question text — the ask site reads
    // resume.answers[question] back (execute.ts), so id must equal the
    // question for the round-trip to land on the right slot.
    const items: AskUserQuestionItem[] = questions.map((q) => ({
      id: q.id ?? q.question,
      question: q.question,
      options: q.options?.map((o) => ({ label: o.label })),
    }));

    const answer = await userQuestions.ask({
      questions: items,
      agent: agent ?? undefined,
      signal,
    });
    return answer;
  } catch (e) {
    // NO_PROVIDER is expected when no UI is attached — not a real error.
    const msg = (e as Error)?.message ?? '';
    if (/NO_PROVIDER/.test(msg)) return null;
    log.warn({ err: msg, sid }, 'dsh ask bridge failed');
    return null;
  }
}

/** Pending dsh submissions by session id — aborted when the park is claimed
 *  out of band (another channel resumed the turn / new message superseded),
 *  so the dsh card is withdrawn and can never double-answer. */
const pendingSubmissions = new Map<string, Set<AbortController>>();

function trackSubmission(sid: string, c: AbortController): void {
  let set = pendingSubmissions.get(sid);
  if (!set) {
    set = new Set();
    pendingSubmissions.set(sid, set);
  }
  set.add(c);
  c.signal.addEventListener(
    'abort',
    () => {
      set?.delete(c);
    },
    { once: true }
  );
}

/** Withdraw every pending dsh submission for `sid`. Called when the park is
 *  claimed through another channel or dropped (resume / abort paths). */
export function cancelDshSubmissions(sid: string): void {
  const set = pendingSubmissions.get(sid);
  if (!set) return;
  pendingSubmissions.delete(sid);
  for (const c of set) c.abort();
}

/** Drive the parked turn through the same engine.resume() funnel the lucky
 *  frontend uses, consuming the resumed stream in the background — its
 *  chunks reach the dsh twin via the pipe's event tap. A stale loser (the
 *  park was answered elsewhere first) gets a null resume and drops out here. */
async function driveResume(sid: string, resume: ResumeValue): Promise<void> {
  try {
    const { ensureEngine } = await import('../agents/coordinator/engine.js');
    const engine = await ensureEngine();
    const resumed = await engine.resume(sid, { sessionId: sid, resume, streaming: true });
    if (typeof resumed !== 'string') {
      for await (const _chunk of resumed) {
        void _chunk;
      }
    }
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'dsh-driven resume failed');
  }
}

/** Single-channel inline-mode waits (surface = "inline"): only the dsh card
 *  answers — no OS popup exists. The submission joins the pending set so
 *  resumeTurn's cancelDshSubmissions withdraws it if the park is claimed out
 *  of band. With `drive` (the fire-and-forget park path), a dsh verdict also
 *  resumes the parked lucky turn through engine.resume(). Returns null when
 *  the dsh channel cannot answer; callers keep their own park timeout as the
 *  backstop. */
export async function inlineApproval(sid: string, entry: ApprovalEntry, drive = false): Promise<ResumeValue | null> {
  const c = new AbortController();
  trackSubmission(sid, c);
  const outcome = await dshSubmitApproval(sid, entry, c.signal);
  if (outcome === null) return null;
  const resume = mapApprovalOutcome(outcome);
  if (drive) void driveResume(sid, resume);
  return resume;
}

/** Ask-channel twin of {@link inlineApproval}. */
export async function inlineAsk(
  sid: string,
  questions: Array<{ id?: string; question: string; options?: Array<{ label: string; value: string }> }>,
  drive = false
): Promise<ResumeValue | null> {
  const c = new AbortController();
  trackSubmission(sid, c);
  const answer = await dshSubmitAsk(sid, questions, c.signal);
  if (answer === null) return null;
  const resume = mapAskAnswer(answer);
  if (drive) void driveResume(sid, resume);
  return resume;
}

function mapApprovalOutcome(outcome: ApprovalOutcome): ResumeValue {
  switch (outcome) {
    case 'allowed-once':
      return { behavior: 'allow' };
    case 'rejected':
      return { behavior: 'deny' };
    case 'cancelled':
      return { behavior: 'deny' };
    case 'unavailable':
      return { behavior: 'deny' };
    default:
      return { behavior: 'deny' };
  }
}

function mapAskAnswer(answer: AskUserQuestionAnswer): ResumeValue {
  const answers: Record<string, string> = {};
  for (const a of answer.answers) {
    answers[a.id] = a.selected[0] ?? a.custom ?? '';
  }
  return { answers };
}
