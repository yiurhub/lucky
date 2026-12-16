/**
 * Park mechanics — the chat half of the agent engine's two interaction
 * waterfalls (approval and user questions). The agent integration's own
 * waterfall listeners live in its adapter package; this module is the
 * engine-neutral mechanics those listeners call: the prompt a chat is shown,
 * the reply grammar that turns an answer back into a verdict, the one park an
 * instance may have in flight with its deadline, and the turn claim that says
 * which sessions a chat is driving at all.
 *
 * What the chat is shown is the engine's own data, in Markdown: the tool or
 * the question, its reason/detail, the call's arguments from the session log,
 * and the choices the approval surface offers (`拒绝` / `允许一次` /
 * `允许始终`), or an ask question's own options by label. A reply names a
 * choice — never an invented verdict. Anything the relay cannot turn into a
 * faithful value — no reachable chat, an unrecognised reply, a question the
 * chat cannot answer — is delegated or settled as unanswered. One park per
 * instance in flight.
 */
import type { SessionSource } from './types.js'
import logger from './logger.js'
import { getAdapter, instanceForSession, lastChatOf } from './index.js'
import { loadGatewayConfig, parkTimeoutMs } from './config.js'

const log = logger('gateway:parks')

/** How long a relayed question waits for the human before it settles as
 *  unanswered. The engine's own asks carry no deadline — they settle on an
 *  answer or on the request's abort — so the chat transport supplies one: a
 *  platform chat must not hold a turn open forever. */
const PARK_TIMEOUT_MS = 10 * 60_000

/** The closed approval outcomes the agent engine's waterfall speaks, restated
 *  here so this module holds no engine import. */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** One question as a park carries it — the fields the chat prompt and its
 *  answer grammar read. */
export interface ParkQuestion {
  id: string
  question: string
  detail?: string
  header?: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
}

/** The human's answer to one question, keyed by its id. */
export interface ParkAnswer {
  id: string
  selected: string[]
  custom?: string
}

/** The gateway turn driving one session right now — the instance it belongs to
 *  and the inbound message that started it, which names both the chat a park on
 *  that session asks and the sender it came from. Written when an inbound
 *  message starts a turn, so nothing downstream guesses either. */
const activeTurn = new Map<string, { instanceId: string; source: SessionSource }>()

/** Record the turn an inbound gateway message is about to start. */
export function noteTurn(instanceId: string, sessionId: string, source: SessionSource): void {
  activeTurn.set(sessionId, { instanceId, source })
}

/** Drop the claim when the turn ends — a park is only ever raised inside the
 *  turn that owns it, so a session the operator later drives from another
 *  surface must not keep answering through its chat. */
export function clearTurn(sessionId: string): void {
  activeTurn.delete(sessionId)
}

/** The instance and chat a session's in-flight gateway turn belongs to, or
 *  undefined for a session no chat is driving (the console, a cron). The same
 *  claim the park relay asks with, read by anything else that has a session
 *  and needs the chat it is talking to — a command line, for one. */
export function turnTargetOf(sessionId: string): { instanceId: string; source: SessionSource } | undefined {
  return activeTurn.get(sessionId)
}

/** The instance a session belongs to, live claim first, then the durable
 *  session binding — the fallback for a turn whose in-memory claim is gone
 *  (a host restart, or the operator driving the bound session from another
 *  surface). */
export function gatewayInstanceOf(sessionId: string): string | undefined {
  return activeTurn.get(sessionId)?.instanceId ?? instanceForSession(sessionId)
}

/** The store one parked question is shown in: the gateway owns its turn, and
 *  its own surface answers.
 *  Undefined for a session no chat drives — that one keeps the engine's own
 *  inline card. */
export function parkTargetOf(
  agent: { id?: unknown } | undefined,
): { instanceId: string; source: SessionSource } | undefined {
  const session = typeof agent?.id === 'string' ? agent.id : ''
  const turn = activeTurn.get(session)
  if (!turn) {
    // A bound session whose turn ended before the park (a parked turn's bridge
    // can resolve at a finish frame) still belongs to its gateway instance:
    // ask that instance's last chat instead of parking on a window nobody is
    // watching.
    const instanceId = instanceForSession(session)
    const chatId = instanceId ? lastChatOf(instanceId) : undefined
    if (instanceId && chatId && getAdapter(instanceId)) {
      log.info({ session, instance: instanceId, chatId }, 'park reclaimed from the session binding')
      return { instanceId, source: { platform: instanceId, chatId } }
    }
    return undefined
  }
  if (!getAdapter(turn.instanceId)) {
    log.warn({ session, instance: turn.instanceId }, 'gateway instance is offline — park delegated')
    return undefined
  }
  return turn
}

/** The one park an instance has in flight (its verdict consumer). */
const pending = new Map<string, { chatId: string; take(text: string): Promise<boolean> }>()
/** Instances with a relay between the admission check and the park record,
 *  so two concurrent relays cannot both claim the slot during `send`. */
const relayBusy = new Set<string>()

/** This instance's park deadline in ms, read from the config the rest of the
 *  gateway obeys. A config it cannot read keeps the transport default rather
 *  than parking forever on a typo'd value. */
export async function parkTimeoutOf(instanceId: string): Promise<number> {
  return parkTimeoutMs(await loadGatewayConfig(), instanceId, PARK_TIMEOUT_MS)
}

/** Consume one inbound message as the pending park's verdict. False hands the
 *  message back to the ordinary path (no park, or a different chat of the same
 *  instance) — a normal message is never eaten by a park it does not answer. */
export function takeVerdict(instanceId: string, chatId: string, text: string): Promise<boolean> {
  // The chat the question was shown in is the verdict's home. Match it by the
  // chat id as well as the instance: a relay whose turn was reclaimed names the
  // bound instance, while the reply may arrive tagged with another instance key.
  let park = pending.get(instanceId)
  if (park && park.chatId !== chatId) park = undefined
  if (!park) {
    for (const candidate of pending.values()) {
      if (candidate.chatId === chatId) { park = candidate; break }
    }
  }
  if (!park) return Promise.resolve(false)
  return park.take(text).then((consumed) => {
    if (consumed) log.info({ instance: instanceId, chatId }, 'park verdict consumed')
    return consumed
  })
}

/** The call's own arguments, read back from the session log — the approval
 *  request carries only toolName/callId, and a human deciding a call needs to
 *  see what it would run. */
export function argsOf(
  agent: { session?: { snapshotEvents(): readonly unknown[] } },
  callId?: string,
): Record<string, unknown> {
  if (!callId) return {}
  try {
    const events = agent.session?.snapshotEvents() as
      Array<{ type: string; data?: { callId?: string; arguments?: string } }> | undefined
    const list = events ?? []
    for (let i = list.length - 1; i >= 0; i--) {
      const event = list[i]
      if (event.type === 'tool/call' && event.data?.callId === callId) {
        return JSON.parse(event.data.arguments ?? '{}') as Record<string, unknown>
      }
    }
  } catch {
    /* unparsable arguments — the prompt still names the tool */
  }
  return {}
}

/** The choices a chat is offered — the same three the approval window
 *  presents (`拒绝` / `允许一次` / `允许始终`), mapped onto the engine's own
 *  outcomes. `remember` is the window's `allowed-always`: the current call is
 *  allowed once, and the operator's rule is persisted by the same
 *  `rememberApproval` the window's verdict runs through. A reply names one of
 *  these — the relay never invents a verdict. */
export const APPROVAL_CHOICES: ReadonlyArray<{ label: string; outcome: ApprovalOutcome; remember?: boolean }> = [
  { label: '拒绝', outcome: 'rejected' },
  { label: '允许一次', outcome: 'allowed-once' },
  { label: '允许始终', outcome: 'allowed-once', remember: true },
]

/** One approval as a chat message. Markdown, because every adapter renders it. */
export function approvalPrompt(toolName: string, reason: string | undefined, args: Record<string, unknown>): string {
  const why = reason ? `\n\n${reason}` : ''
  const shown = Object.keys(args).length
    ? `\n\n\`\`\`json\n${JSON.stringify(args, null, 2).slice(0, 800)}\n\`\`\``
    : ''
  const choices = APPROVAL_CHOICES.map((choice, i) => `${i + 1}. **${choice.label}**`).join('\n')
  return `**等待审批** · \`${toolName}\`${why}${shown}\n\n${choices}`
}

/** The human's reply as one of those choices — a choice number, or the label
 *  the message showed. Anything else is not a decision, and the question is
 *  repeated rather than guessed at. */
export function approvalChoice(text: string): (typeof APPROVAL_CHOICES)[number] | undefined {
  const reply = text.trim()
  const index = Number(reply)
  if (Number.isInteger(index) && index >= 1 && index <= APPROVAL_CHOICES.length) {
    return APPROVAL_CHOICES[index - 1]
  }
  return APPROVAL_CHOICES.find(choice => choice.label.trim().toLowerCase() === reply.toLowerCase())
}

/** One question as a chat message: the question and its options are the
 *  engine's, the numbering is the chat's own way of naming one. Markdown
 *  throughout. */
export function askPrompt(question: ParkQuestion, index: number, total: number): string {
  const title = [total > 1 ? `问题 ${index + 1}/${total}` : '问题', question.header].filter(Boolean).join(' · ')
  const detail = question.detail ? `\n\n> ${question.detail.replace(/\n/g, '\n> ')}` : ''
  const options = question.options?.length
    ? `\n\n${question.options
      .map((option, i) => `${i + 1}. **${option.label}**${option.description ? ` — ${option.description}` : ''}`)
      .join('\n')}`
    : ''
  // How to answer is the one thing the question does not say: a chat has no
  // buttons, so the reply grammar is spelled out — by shape, in one line.
  const hint = !question.options?.length
    ? '_直接回复你的答案。_'
    : question.multiSelect
      ? '_回复序号或选项名称，多个用逗号分隔。_'
      : '_回复序号或选项名称。_'
  return `**${title}**\n\n${question.question}${detail}${options}\n\n${hint}`
}

/** The human's reply as one answer — undefined when it matches no option and
 *  cannot stand as free text. A reply to a question that offers options is a
 *  choice, never `custom`: the model reads those two differently. */
export function askAnswer(
  question: ParkQuestion,
): (text: string) => ParkAnswer | undefined {
  const options = question.options ?? []
  return (text) => {
    const reply = text.trim()
    if (!reply) return undefined
    if (!options.length) return { id: question.id, selected: [], custom: reply }
    const selected: string[] = []
    for (const token of reply.split(/[,，、\s]+/).filter(Boolean)) {
      const index = Number(token)
      const wanted = token.trim().toLowerCase()
      const option =
        Number.isInteger(index) && index >= 1 && index <= options.length
          ? options[index - 1]
          : options.find(o => o.label.trim().toLowerCase() === wanted)
      if (!option) return undefined
      if (!selected.includes(option.label)) selected.push(option.label)
    }
    if (!selected.length || (!question.multiSelect && selected.length > 1)) return undefined
    return { id: question.id, selected }
  }
}

/** A relay in flight: `delivered` false means no question reached the chat
 *  (no adapter, a park already in flight, a refused send), so the caller
 *  delegates. `value` is the human's answer. A delivered relay without one
 *  ended on the deadline (`timedOut`) or on the request's abort — the two need
 *  different verdicts, and only the signal can tell them apart after the
 *  fact. */
export interface Relay<T> {
  delivered: boolean
  value?: T
  /** The park deadline passed with nobody answering — a decision the caller
   *  makes itself rather than one the engine should wait on. */
  timedOut?: boolean
}

/** Hold the instance's park slot until a reply parses. Every exit path settles
 *  the slot: the reply, the deadline, or the request's abort. */
function hold<T>(
  instanceId: string,
  chatId: string,
  prompt: string,
  parse: (text: string) => T | undefined,
  signal?: AbortSignal,
  timeoutMs = PARK_TIMEOUT_MS,
): Promise<Relay<T>> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: Relay<T>): void => {
      if (settled) return
      settled = true
      pending.delete(instanceId)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const timer = setTimeout(() => {
      log.warn({ instance: instanceId, chatId }, 'park unanswered before the deadline — rejecting')
      void getAdapter(instanceId)
        ?.send(chatId, '⌛ 这个问题超时未回复，已放弃本次等待。')
        .catch(() => undefined)
      finish({ delivered: true, timedOut: true })
    }, timeoutMs)
    timer.unref()
    const onAbort = (): void => { finish({ delivered: true }) }
    signal?.addEventListener('abort', onAbort, { once: true })
    pending.set(instanceId, {
      chatId,
      take: async (text) => {
        const value = parse(text)
        if (value !== undefined) {
          finish({ delivered: true, value })
          return true
        }
        // Not an answer: the question is still open, so it is repeated rather
        // than settled with a verdict the model would misread.
        await getAdapter(instanceId)
          ?.send(chatId, prompt)
          .catch(() => undefined)
        return true
      },
    })
    // An already-aborted signal never fires the listener above.
    if (signal?.aborted) finish({ delivered: true })
  })
}

/** Send one question to the chat and wait for its answer. */
export async function relay<T>(
  instanceId: string,
  chatId: string,
  prompt: string,
  parse: (text: string) => T | undefined,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<Relay<T>> {
  const adapter = getAdapter(instanceId)
  if (!adapter) {
    log.warn({ instance: instanceId }, 'no adapter for the instance — park delegated')
    return { delivered: false }
  }
  if (pending.has(instanceId) || relayBusy.has(instanceId)) {
    log.warn({ instance: instanceId }, 'a park is already in flight — park delegated')
    return { delivered: false }
  }
  relayBusy.add(instanceId)
  try {
    const sent = await adapter.send(chatId, prompt)
    if (!sent.success) {
      log.warn({ instance: instanceId, err: sent.error }, 'park could not be relayed')
      return { delivered: false }
    }
    log.info({ instance: instanceId, chatId }, 'park relayed to the chat')
    return await hold(instanceId, chatId, prompt, parse, signal, timeoutMs)
  } finally {
    relayBusy.delete(instanceId)
  }
}

/** Relay one ask question at a time, in order — the chat answers the question
 *  it was shown, and each answer keeps its question id. Undefined abandons the
 *  whole relay, so the engine's own chain produces the outcome instead of a
 *  half-filled answer the model would misread. */
export async function relayQuestions(
  instanceId: string,
  chatId: string,
  questions: ParkQuestion[],
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ParkAnswer[] | undefined> {
  const answers: ParkAnswer[] = []
  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]
    const result = await relay(
      instanceId,
      chatId,
      askPrompt(question, i, questions.length),
      askAnswer(question),
      signal,
      timeoutMs,
    )
    if (result.value === undefined) return undefined
    answers.push(result.value)
  }
  return answers
}
