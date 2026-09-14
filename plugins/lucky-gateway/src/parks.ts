/**
 * Park relay — dsh's two interaction waterfalls (`approval/request`,
 * user-questions/request) reach the platform chat a gateway session talks to.
 * dsh's terminal answerers cannot ask a chat: the approval waterfall ends at
 * `unavailable` (fail-closed) and the ask waterfall at `NO_PROVIDER`, so a
 * tool needing wider access is silently refused and a model question errors
 * out. This listener claims those parks for gateway sessions only; every
 * other session — lucky's chat surface, unattended drivers, the dsh web card
 * — is delegated through `next()` untouched.
 *
 * A park belongs to a session a gateway turn is driving right now, and to the
 * chat the inbound message that started that turn came from. The park is
 * relayed as a platform message; the human's reply IN THAT CHAT is its
 * verdict, spoken in dsh's own vocabulary. Anything the relay cannot turn into
 * a faithful dsh value — no reachable chat, an unrecognised reply, a question
 * the chat cannot answer — is delegated or settled as unanswered, never
 * invented. One park per instance is in flight at a time.
 */
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-user-approval';
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import logger from './logger.js';
import { getAdapter } from './index.js';

const log = logger('gateway:parks');

/** How long a relayed park waits for the human before it settles as
 *  unanswered. dsh's own parks carry no deadline — `holdPark` settles on a
 *  verdict or on the request's abort — so the chat transport supplies one:
 *  an unattended instance must not hold a turn open forever. */
const PARK_TIMEOUT_MS = 10 * 60_000;

/** Replies that are an approval decision, in dsh's `ApprovalOutcome`
 *  vocabulary. Nothing else is one: an unrecognised reply repeats the
 *  question rather than inventing a verdict. */
const ALLOW_REPLIES = new Set(['allow', 'yes', 'y', 'ok', '1', '允许', '同意', '可以']);
const DENY_REPLIES = new Set(['deny', 'no', 'n', '2', '拒绝', '不允许', '否']);

/** The gateway turn driving one session right now — the instance and the chat
 *  a park on that session belongs to. Written when an inbound message starts a
 *  turn, so a park never guesses which chat to ask. */
const activeTurn = new Map<string, { instanceId: string; chatId: string }>();

/** Record the turn an inbound gateway message is about to start. */
export function noteTurn(instanceId: string, sessionId: string, chatId: string): void {
  activeTurn.set(sessionId, { instanceId, chatId });
}

/** The one park an instance has in flight (its verdict consumer). */
const pending = new Map<string, { chatId: string; take(text: string): Promise<boolean> }>();

/** Consume one inbound message as the pending park's verdict. False hands the
 *  message back to the ordinary path (no park, or a different chat of the same
 *  instance) — a normal message is never eaten by a park it does not answer. */
export function takeVerdict(instanceId: string, chatId: string, text: string): Promise<boolean> {
  const park = pending.get(instanceId);
  if (!park || park.chatId !== chatId) return Promise.resolve(false);
  return park.take(text);
}

/** The instance and chat a park on this agent's session belongs to — absent
 *  for every session no gateway turn is driving. */
function targetOf(agent: { id?: unknown } | undefined): { instanceId: string; chatId: string } | undefined {
  const turn = activeTurn.get(String(agent?.id ?? ''));
  return turn && getAdapter(turn.instanceId) ? turn : undefined;
}

/** The tool call's own arguments: the approval request carries only
 *  toolName/callId, and a permission question is only answerable with them. */
function argsOf(
  agent: { session?: { snapshotEvents(): readonly unknown[] } },
  callId?: string
): Record<string, unknown> {
  if (!callId) return {};
  try {
    const events = agent.session?.snapshotEvents() as
      Array<{ type: string; data?: { callId?: string; arguments?: string } }> | undefined;
    for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
      const event = events![i]!;
      if (event.type === 'tool/call' && event.data?.callId === callId) {
        return JSON.parse(event.data.arguments ?? '{}') as Record<string, unknown>;
      }
    }
  } catch {
    /* unparsable arguments — the question still names the tool */
  }
  return {};
}

/** What the chat is asked to decide. */
function approvalPrompt(toolName: string, reason?: string, args?: Record<string, unknown>): string {
  const shown = args && Object.keys(args).length ? `\n${JSON.stringify(args).slice(0, 400)}` : '';
  const why = reason ? `\n${reason}` : '';
  return `◐ 需要确认：${toolName}${why}${shown}\n回复「允许」执行本次操作，回复「拒绝」放弃。`;
}

/** The human's reply as a dsh `ApprovalOutcome` — undefined when it is not a
 *  decision at all. */
function approvalOutcome(text: string): 'allowed-once' | 'rejected' | undefined {
  const reply = text.trim().toLowerCase();
  if (ALLOW_REPLIES.has(reply)) return 'allowed-once';
  if (DENY_REPLIES.has(reply)) return 'rejected';
  return undefined;
}

/** One question as a chat message: options are numbered so a reply names one
 *  by position, a question without options asks for free text. */
function askPrompt(question: AskUserQuestionItem, index: number, total: number): string {
  const head = `◐ ${total > 1 ? `问题 ${index + 1}/${total} ` : ''}${question.header ? `【${question.header}】` : ''}${question.question}`;
  const detail = question.detail ? `\n${question.detail}` : '';
  const options = question.options?.length
    ? `\n${question.options
        .map((option, i) => `${i + 1}. ${option.label}${option.description ? `（${option.description}）` : ''}`)
        .join('\n')}\n回复序号${question.multiSelect ? '（可多选，用逗号分隔）' : ''}，或直接回复你的答案。`
    : '\n直接回复你的答案。';
  return `${head}${detail}${options}`;
}

/** The human's reply as one `AskUserQuestionAnswerItem` — undefined when it
 *  matches no option and cannot stand as free text. A reply to a question that
 *  offers options is a choice, never `custom`: the model reads those two
 *  differently. */
function askAnswer(
  question: AskUserQuestionItem
): (text: string) => { id: string; selected: string[]; custom?: string } | undefined {
  const options = question.options ?? [];
  return (text) => {
    const reply = text.trim();
    if (!reply) return undefined;
    if (!options.length) return { id: question.id, selected: [], custom: reply };
    const selected: string[] = [];
    for (const token of reply.split(/[,，、\s]+/).filter(Boolean)) {
      const index = Number(token);
      const option =
        Number.isInteger(index) && index >= 1 && index <= options.length
          ? options[index - 1]
          : options.find((o) => o.label === token);
      if (!option) return undefined;
      if (!selected.includes(option.label)) selected.push(option.label);
    }
    if (!selected.length || (!question.multiSelect && selected.length > 1)) return undefined;
    return { id: question.id, selected };
  };
}

/** A relay in flight: `delivered` false means no question reached the chat
 *  (no adapter, a park already in flight, a refused send), so the caller
 *  delegates. `value` is the human's answer; a delivered relay without one
 *  ended on the deadline or the request's abort. */
interface Relay<T> {
  delivered: boolean;
  value?: T;
}

/** Hold the instance's park slot until a reply parses. Every exit path settles
 *  the slot: the reply, the deadline, or the request's abort. */
function hold<T>(
  instanceId: string,
  chatId: string,
  prompt: string,
  parse: (text: string) => T | undefined,
  signal?: AbortSignal
): Promise<Relay<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: Relay<T>): void => {
      if (settled) return;
      settled = true;
      pending.delete(instanceId);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ delivered: true }), PARK_TIMEOUT_MS);
    timer.unref?.();
    const onAbort = (): void => finish({ delivered: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(instanceId, {
      chatId,
      take: async (text) => {
        const value = parse(text);
        if (value !== undefined) {
          finish({ delivered: true, value });
          return true;
        }
        // Not an answer: the question is still open, so it is repeated rather
        // than settled with a verdict the model would misread.
        await getAdapter(instanceId)
          ?.send(chatId, prompt)
          .catch(() => undefined);
        return true;
      },
    });
    // An already-aborted signal never fires the listener above.
    if (signal?.aborted) finish({ delivered: true });
  });
}

/** Send one question to the chat and wait for its answer. */
async function relay<T>(
  instanceId: string,
  chatId: string,
  prompt: string,
  parse: (text: string) => T | undefined,
  signal?: AbortSignal
): Promise<Relay<T>> {
  const adapter = getAdapter(instanceId);
  if (!adapter || pending.has(instanceId)) return { delivered: false };
  const sent = await adapter.send(chatId, prompt);
  if (!sent.success) {
    log.warn({ instance: instanceId, err: sent.error }, 'park could not be relayed');
    return { delivered: false };
  }
  return hold(instanceId, chatId, prompt, parse, signal);
}

/** Relay one ask question at a time, in order — the chat answers the question
 *  it was shown, and each answer keeps its question id. Undefined abandons the
 *  whole relay, so dsh's own chain produces the outcome instead of a
 *  half-filled answer the model would misread. */
async function relayQuestions(
  instanceId: string,
  chatId: string,
  questions: AskUserQuestionItem[],
  signal?: AbortSignal
): Promise<AskUserQuestionAnswer['answers'] | undefined> {
  const answers: AskUserQuestionAnswer['answers'] = [];
  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]!;
    const result = await relay(
      instanceId,
      chatId,
      askPrompt(question, i, questions.length),
      askAnswer(question),
      signal
    );
    if (result.value === undefined) return undefined;
    answers.push(result.value);
  }
  return answers;
}

/** Register the gateway's answerers on dsh's two interaction waterfalls.
 *  Registered plain, never prepended: every answerer composed ahead of this
 *  one keeps its say — lucky's chat surface for a chat-driven session, the
 *  deny rules, the dsh web card — and the relay takes the fail-closed
 *  outcome the chain would otherwise settle on, so a park the chat cannot
 *  take still lands exactly where it lands today. */
export function installParkRelay(ctx: Context): void {
  ctx.on('approval/request', async (req, next) => {
    const target = targetOf(req.agent);
    if (!target) return next();
    const prompt = approvalPrompt(req.toolName, req.reason, argsOf(req.agent, req.callId));
    const result = await relay(target.instanceId, target.chatId, prompt, approvalOutcome, req.signal);
    if (!result.delivered) return next();
    // The human was asked and did not decide: dsh's own outcome for an
    // unanswered park. `decide()` races the signal too, so an abandoned
    // request lands on 'cancelled' whatever this returns.
    return result.value ?? (req.signal?.aborted ? 'cancelled' : 'unavailable');
  });
  ctx.on('user-questions/request', async (request, next) => {
    const target = targetOf(request.agent);
    if (!target) return next();
    const answers = await relayQuestions(target.instanceId, target.chatId, request.questions, request.signal);
    if (answers) return { answers };
    // An abandoned ask is dsh's own ASK_ABORTED: ask() maps any other throw on
    // an aborted signal onto it. An ask that was merely never answered
    // delegates, so the chain's own terminal decides.
    if (request.signal?.aborted) throw new Error('ask_user_question was aborted before the user answered');
    return next();
  });
}
