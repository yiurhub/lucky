/** Native dsh agent driver — lucky has no loop of its own. Sessions are
 *  registered on ctx.agents (created/resumed through the upstream AgentLoop
 *  factory), turns are driven with followup/steer, and the chat wire frames
 *  (start/content/thinking/tool_call/finish) are DERIVED from the session's
 *  `session/event` firehose. The SSE contract is unchanged: only the event
 *  source moved from the removed QueryEngine pipe to the dsh session log. */
import { randomUUID } from 'crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentContext } from '@lucky/agent-contract'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { SessionId, type Session as SessionType, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createMessage, type ContentBlock, type ContentBlockMap, type UserMessage } from '@deepseek-ai/dsh-llm'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
// Type-only, load-bearing: the `permission/preset` SessionEvent this module
// switches on rides the presets package's declaration merge.
import type {} from '@deepseek-ai/dsh-permission-presets'
import logger from '@lucky/util-core/logger.js'
import { getDefaultCwd } from '@lucky/settings/store.js'
import { getEffectiveModelConfig, getGlobalDefaultModel } from '@lucky/providers'
import { dispatch, EVENTS } from '@lucky/events'
import { writeUsageRow } from '@lucky/usage/store.js'
import { computeCallCost } from '@lucky/usage/cost.js'
import { frameText } from '@lucky/agent/wire.js'
import type { PermissionUpdateDestination } from '@lucky/permissions'
import type { IResponseMessage, FinishUsage, ThinkingData } from '@lucky/agent/wire.js'
import { getDshContext, isDshHostReady } from './host.js'
import { reasoningOfBlocks, textOfBlocks } from './read.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { isSelfPick, markSelfPick } from './selection-source.js'

const log = logger('dsh-loop')

/** Sessions whose CURRENT turn is driven by lucky's interactive chat surface
 *  (chat / openai routes). The approval answerer parks THESE turns on the
 *  frontend's verdict (window surface); every other turn — the platform bridge,
 *  cron, and a session the user is driving from the dsh web UI — falls through
 *  to the composed answerer chain (dsh inline card). The claim lasts one turn
 *  and is dropped on `turn/end`: the same session can be driven from either
 *  surface, so the park target follows the turn, never the session.
 *  Unattended drivers set the session approval policy to `never` and never
 *  park at all. */
const chatDriven = new Set<string>()

/** Live sessions established by this module, by lucky session id — the sync
 *  face fs.ts / read.ts / interaction.ts read (the dsh store has no sync get). */
const liveSessions = new Map<string, SessionType>()

/** Live agent handles owned by this module, by session id — the disposer
 *  capability ctx.agents.create/resume returned (session delete path). */
const handles = new Map<string, AgentHandle>()

/** Interactive park waiting on the frontend verdict (window surface). */
interface PendingPark {
  kind: 'approval' | 'ask'
  resolve: (verdict: unknown) => void
  settle: () => void
}
const pendingParks = new Map<string, PendingPark>()

/** Whether `sid` is driven through this module (chat-originated). */
export function isChatDrivenSession(sid: string): boolean {
  return chatDriven.has(sid)
}

/** The live dsh session for a lucky session id (null when the host is down
 *  or the session was never established). */
export function getDshSession(sid: string): SessionType | null {
  return liveSessions.get(sid) ?? null
}

/** Drop everything cached from a dsh tree that no longer exists. The host
 *  supervisor calls this between disposing a dead tree and booting its
 *  replacement: every entry here points at a Session / AgentHandle / park
 *  belonging to the old tree, and a turn that later resolved one would drive
 *  a corpse (the parks would never settle, the heal path would rebuild with
 *  the wrong branch). The maps refill through ensureDshAgent on the new tree. */
export function resetDshRuntimeState(): void {
  chatDriven.clear()
  liveSessions.clear()
  handles.clear()
  pendingParks.clear()
  hubs.clear()
}

// ── agent lifecycle ──

/** Agent options for one session: its own bound route ("provider/model" +
 *  explicit reasoning effort) when the log carries one, else lucky's
 *  configured primary route. The loop seeds its first request from these
 *  options and only honours a persisted effort when the routes match, so
 *  options must name the session's route — not the global default. */
async function agentOptionsFor(sid: string): Promise<AgentOptions> {
  try {
    const { getSession, splitModelId } = await import('@lucky/session/config.js')
    const s = await getSession(sid)
    if (s && s.config.model) {
      const { provider, model } = await splitModelId(s.config.model)
      if (provider && model) {
        return {
          provider,
          model,
          ...(s.config.effort && s.config.effort !== 'auto' ? { reasoningEffort: s.config.effort as never } : {}),
        }
      }
    }
  } catch {
    /* session fold unreadable — the global default stands */
  }
  try {
    // dsh's own global default, through the one accessor — a session with no
    // bound model follows it, exactly as dsh's own selector would.
    const modelId = getGlobalDefaultModel()
    const cfg = getEffectiveModelConfig(modelId)
    const bare = modelId.includes('/') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId
    if (cfg?.provider && bare) return { provider: cfg.provider, model: bare }
    const [p, m] = modelId.split('/')
    if (p && m) return { provider: p, model: m }
  } catch {
    /* config unreadable — the caller's values stand on their own */
  }
  return {}
}

/** Hold one interactive park open until the frontend verdict (resume POST) or
 *  the request signal settles it. Emits the park frame to attached streams. */
function holdPark(sid: string, kind: 'approval' | 'ask', payload: unknown, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve) => {
    const park: PendingPark = {
      kind,
      resolve,
      settle: () => {
        if (pendingParks.get(sid) === park) pendingParks.delete(sid)
      },
    }
    pendingParks.set(sid, park)
    hubFor(sid)
    hubPush(sid, parkFrame(sid, kind, payload))
    const onAbort = (): void => {
      park.settle()
      resolve(undefined)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Deliver the frontend's verdict to the pending park (resume POST path).
 *  Returns false when nothing is parked. */
export function resolvePark(sid: string, verdict: unknown): boolean {
  const park = pendingParks.get(sid)
  if (!park) return false
  park.settle()
  park.resolve(verdict)
  return true
}

/** Build the client-facing park frame — the dsh-native park payload straight
 *  through: approval = the ApprovalRequest facts (toolName/arguments/callId/
 *  reason), ask = the AskUserQuestionItem list verbatim. The OS popup renders
 *  the same content the dsh inline card would. */
function parkFrame(sid: string, kind: 'approval' | 'ask', payload: unknown): IResponseMessage {
  const h = hubFor(sid)
  const base = { msg_id: h.msgId || randomUUID(), conversation_id: sid, turn_id: h.turnId || undefined }
  return { type: kind === 'ask' ? 'ask' : 'permission', data: payload, ...base }
}

/** Look up a tool call's logged name + arguments — the result event carries
 *  only the message (whose source/block restate the callId), so identity and
 *  tool name are recovered from the paired `tool/call` log entry. */
function callFromLog(session: SessionType, callId?: string): { name: string; args: unknown } | undefined {
  if (!callId) return undefined
  // dsh deprecated synchronous event-history readers ("existing logic may remain
  // unmigrated for now, but new calls are prohibited" —
  // .agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-
  // session-event-reads): this cold-session lookup waits for the migration onto
  // a projection.
  // oxlint-disable-next-line no-deprecated
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as { type: string; data?: { callId?: string; name?: string; arguments?: string } }
    if (e.type === 'tool/call' && e.data?.callId === callId) {
      let args: unknown
      try {
        args = JSON.parse(e.data.arguments ?? '{}')
      } catch {
        args = undefined
      }
      return { name: e.data.name ?? '', args }
    }
  }
  return undefined
}

interface PresetService {
  resolve(id?: string): Promise<{ id: string }>
  mount(agentCtx: Context, id: string): Promise<void>
}

/** Compose the session's agent world the same way the dsh web app does: the
 *  default agent preset's composition carries the tool catalog and prompt
 *  sections — without this mount a factory-created session sees only
 *  root-registered tools. */
async function composePreset(
  ctx: Context,
  sid: string,
): Promise<{ presetId?: string; setup: (agentCtx: Context) => Promise<void> }> {
  const presets = ctx.get('agentPresets') as PresetService | undefined
  // The loop commits whatever the setup returns as a binding, so a setup body
  // must stay void — mount() resolves to the composed preset, not a handle.
  const noSetup = async (): Promise<void> => {}
  if (!presets) return { setup: noSetup }
  try {
    const resolved = await presets.resolve(undefined)
    return {
      presetId: resolved.id,
      setup: async (agentCtx): Promise<void> => {
        await presets.mount(agentCtx, resolved.id)
      },
    }
  } catch (e) {
    log.warn({ err: errorMessage(e), sid }, 'agent preset resolve failed — host composition only')
    return { setup: noSetup }
  }
}

/** Per-session writes every twin lucky drives needs, and no dsh-side create
 *  performs: the headless admission (nobody on a platform chat can answer a
 *  park, so the bare approval policy is written) and the default persona
 *  binding the character card's prompt section reads. The persona bind skips a
 *  session that already carries one. A twin created through dsh's own session
 *  seam therefore gets established here. */
/** The session's own `approval/policy` override, read through dsh's own
 *  service (`ApprovalService.overrideOf`) — the fold is dsh's, so a lucky copy
 *  could only drift from it. */
function approvalPolicyOf(ctx: Context, session: SessionType): string | undefined {
  const approval = ctx.get('approval') as
    | { overrideOf(target: SessionType): string | undefined }
    | undefined
  return approval?.overrideOf(session)
}

function establish(sid: string, session: SessionType, opts: { unattended?: boolean }): void {
  if (opts.unattended) setApprovalPolicy(session, 'never')
  void import('@lucky/persona')
    .then(async (m) => {
      const bound = (await m.listPersonaBindings())[sid]
      if (!bound) await m.setSessionPersona(sid, 'lucky')
      return bound
    })
    .catch(() => undefined)
}

/** Short memo for the persisted-presence probe — list walks the whole store
 *  per call (the dshLogVersion memo precedent); 1s staleness at most delays a
 *  self-heal to the next message. */
const presenceMemo = new Map<string, { until: number; present: boolean }>()
const PRESENCE_MEMO_MS = 1000

/** Whether the session's durable log still exists — the guard for the
 *  registry fast path, which otherwise blindly drives a live agent onto a
 *  log deleted out of band (the append-ENOENT loop). Probed straight against
 *  sessionPersistence: dshLogVersion short-circuits on the live twin and can
 *  never see this deletion. A probe fault fails open to the plain fast path. */
async function persistedLogPresent(ctx: Context, sid: string): Promise<boolean> {
  const memo = presenceMemo.get(sid)
  if (memo && memo.until > Date.now()) return memo.present
  try {
    const present = (await ctx.sessionPersistence.list()).some(s => s.header.id === sid)
    presenceMemo.set(sid, { until: Date.now() + PRESENCE_MEMO_MS, present })
    return present
  } catch {
    return true
  }
}

/** Register the session in the workspace owning `cwd` — membership is a second
 *  write a dsh agent create does not perform (the workspace `attachSession`
 *  its session controller runs after `agents.createSession`), so a session
 *  lucky establishes on its own id shows ungrouped. `create` is idempotent and
 *  adopts an unowned directory the way dsh's own picker does. Best-effort:
 *  grouping is a display concern, never a reason to fail an establishment. */
export async function attachWorkspace(ctx: AgentContext, sid: string, cwd: string | undefined): Promise<void> {
  if (cwd === undefined) return
  try {
    const registry = ctx.workspaceRegistry
    const workspace = await registry.create(cwd)
    await workspace.attachSession(SessionId(sid))
  } catch (e) {
    log.warn({ err: errorMessage(e), sid }, 'dsh workspace membership not registered')
  }
}

/** Ensure the session's native agent exists (resume the persisted log, else
 *  create) and return it. Null when the host is down or establishment
 *  failed — headless callers degrade, the chat path throws. `chat` marks the
 *  session's turn as driven by lucky's interactive chat surface (the only turns
 *  whose approval/ask park on the Live2D window); config-layer twins, background
 *  drivers and unattended turns leave the native waterfall alone. */
export async function ensureDshAgent(
  sid: string,
  opts: { cwd?: string; unattended?: boolean; chat?: boolean } = {},
): Promise<Agent | null> {
  if (!isDshHostReady()) return null
  const ctx = await getDshContext()
  const existing = ctx.agents.get(SessionId(sid))
  if (existing && (await persistedLogPresent(ctx, sid))) {
    liveSessions.set(sid, existing.session)
    if (opts.chat) chatDriven.add(sid)
    // A twin this module never created (dsh's own session seam, the web UI)
    // never passed the establishment writes below — apply them here.
    if (!handles.has(sid)) establish(sid, existing.session, opts)
    // A session this process has already driven still has to honour a caller
    // that wants it unattended only now (a dispatch switching drivers): the
    // policy is durable log state, and `establish` above has already run. Only
    // written when the log does not carry it, so the check costs a fold and
    // never appends an event per turn.
    if (opts.unattended && approvalPolicyOf(ctx, existing.session) !== 'never') {
      setApprovalPolicy(existing.session, 'never')
    }
    return existing
  }
  if (existing) {
    // The durable log vanished under a live agent (nothing in dsh or lucky
    // deletes logs, but a manual store clean does — every followup then dies
    // on append-ENOENT forever). Rebuild on the same id: the teardown must be
    // awaited or the create transaction below trips over the still-live
    // session. An externally-owned agent (driven from the dsh web) grants
    // dispose to its owner only — no lucky handle, no heal; warn and keep it.
    if (!handles.has(sid)) {
      // A log-less twin is either a just-created one (nothing lost) or a live
      // agent whose store vanished (nothing to heal — no handle to rebuild
      // with). Only the second is worth a warning.
      // The sequence number is dsh's own answer to "has anything been logged"
      // (`blank`'s live fallback reads it the same way) — no history scan.
      if (existing.session.seq > 0) {
        log.warn({ sid }, 'persisted log missing under an externally-owned agent — heal skipped')
      }
      liveSessions.set(sid, existing.session)
      if (opts.chat) chatDriven.add(sid)
      establish(sid, existing.session, opts)
      return existing
    }
    log.warn({ sid }, 'persisted log missing under a live agent — rebuilding')
    await disposeDshTwinAwaited(sid)
  }
  const agentOptions = await agentOptionsFor(sid)
  // Session cwd: the caller's pin (Explorer binding / fork inheritance), else
  // the configured default workspace, else the backend process cwd. Only a
  // deliberately chosen cwd names a workspace to join (below).
  const workspaceCwd = opts.cwd ?? getDefaultCwd()
  const cwd = workspaceCwd ?? process.cwd()
  const { presetId, setup } = await composePreset(ctx, sid)
  try {
    const create = (): Promise<AgentHandle> =>
      ctx.agents.create({
        sessionId: SessionId(sid),
        meta: { cwd, ...(presetId ? { agentPreset: presetId } : {}) },
        agentOptions,
        setup,
      })
    let handle: AgentHandle
    try {
      handle = await ctx.agents.resume({ resumeSessionId: SessionId(sid), agentOptions, setup })
    } catch {
      // lucky's own addition rather than dsh behaviour: dsh's own resolver
      // raises a not-found error for a session with no persisted log, and
      // lucky creates the agent on the caller-supplied id instead.
      try {
        handle = await create()
      } catch (e) {
        // The just-disposed twin's persistence state/preparation can release a
        // beat after the awaited teardown (createCore's first gate re-reads
        // them) — one short wait, one retry, then the caller's error path.
        if (!/already exists in this backend/.test(errorMessage(e))) throw e
        await new Promise(resolve => setTimeout(resolve, 300))
        handle = await create()
      }
    }
    handles.set(sid, handle)
    liveSessions.set(sid, handle.agent.session)
    if (opts.chat) chatDriven.add(sid)
    establish(sid, handle.agent.session, opts)
    // A resumed log keeps the cwd it was created with — that, not this call's,
    // is the path membership is validated against.
    if (workspaceCwd !== undefined) await attachWorkspace(ctx as unknown as AgentContext, sid, handle.agent.session.header.cwd)
    return handle.agent
  } catch (e) {
    log.warn({ err: errorMessage(e), sid }, 'ensure dsh agent failed')
    return null
  }
}

/** Tear down ONE session's live agent (registry entry + store entry) — the
 *  lucky delete path calls this so a removed session does not linger in dsh. */
export function disposeDshTwin(sid: string): void {
  void disposeDshTwinAwaited(sid)
}

/** Awaitable teardown — the self-heal's same-id rebuild must see the
 *  registry/store entries actually gone before ensureDshAgent falls through
 *  to create, or the create transaction trips over the still-live session
 *  ("cannot prepare session X while it is live"). */
export async function disposeDshTwinAwaited(sid: string): Promise<void> {
  chatDriven.delete(sid)
  pendingParks.delete(sid)
  hubs.delete(sid)
  liveSessions.delete(sid)
  const handle = handles.get(sid)
  handles.delete(sid)
  if (!handle) return
  try {
    await handle.dispose()
  } catch (e: unknown) {
    log.warn({ err: errorMessage(e), sid }, 'dispose dsh agent failed')
  }
}

// ── wire-frame derivation (session events → lucky SSE contract) ──

interface HubState {
  turnId: string
  msgId: string
  open: boolean
  usage: FinishUsage
  /** Epoch ms the open step was appended on — the model call's start. */
  stepStartedAt?: number
  /** Visible characters streamed in the CURRENT step. A settled message is
   *  the fallback when its step never emitted live deltas; per-step, because
   *  a turn has one assistant message per model call. */
  stepTextChars: number
  /** Reasoning characters streamed in the current step — the same fallback
   *  for the Think row. */
  stepReasoningChars: number
  /** Live surfaces attached to this session's frames (the Live2D chat view
   *  behind dsh's own composer). A turn that starts while one is attached
   *  claims its parks for lucky's windows. */
  attached: number
  subscribers: Set<(f: IResponseMessage) => void>
}

/** Live turn wire state per session — minted on turn/start, cleared on
 *  turn/end, so a mid-turn attach (resume stream) reuses the same ids. */
const hubs = new Map<string, HubState>()

function hubFor(sid: string): HubState {
  let h = hubs.get(sid)
  if (!h) {
    h = { turnId: '', msgId: '', open: false, usage: {}, stepTextChars: 0, stepReasoningChars: 0, attached: 0, subscribers: new Set() }
    hubs.set(sid, h)
  }
  return h
}

function hubPush(sid: string, frame: IResponseMessage): void {
  const h = hubs.get(sid)
  if (!h) return
  for (const sub of h.subscribers) {
    try {
      sub(frame)
    } catch {
      /* a dead subscriber never blocks the others */
    }
  }
}

/** Fire-and-forget per-LLM-call usage row (hermes-parity global store). dsh's
 *  TokenUsage is DISJOINT — `inputTokens` is uncached input, cache rides the
 *  sibling fields — while the store wants TOTAL input with per-call costs, so
 *  the buckets re-add here. Best-effort: a failure never reaches the firehose. */
function recordCallUsage(
  sid: string,
  message: unknown,
  u: Record<string, number | undefined>,
  latencyMs: number | null,
): void {
  try {
    const src = (message as { source?: { provider?: string; model?: string }; id?: string }).source ?? {}
    const model = typeof src.model === 'string' && src.model ? src.model : null
    const fresh = u.inputTokens ?? 0
    const output = u.outputTokens ?? 0
    const cacheRead = u.cacheReadTokens ?? 0
    const cacheWrite = u.cacheWriteTokens ?? 0
    writeUsageRow(sid, {
      messageId: (message as { id?: string }).id ?? '',
      createdAt: Date.now(),
      totalTokens: u.totalTokens ?? fresh + output + cacheRead + cacheWrite,
      inputTokens: fresh + cacheRead + cacheWrite,
      outputTokens: output,
      cacheRead,
      cacheWrite,
      reasoningTokens: u.reasoningTokens ?? null,
      model,
      provider: model ? (getEffectiveModelConfig(model)?.provider ?? src.provider ?? null) : null,
      latencyMs,
      statusCode: 200,
      inputTokenSemantics: 1,
      ...computeCallCost(model, fresh, output, cacheRead, cacheWrite),
      task: 'main',
    })
  } catch {
    /* audit-only — a usage write never blocks a turn */
  }
}

/** Structural face of the gateway's turn claim — the `luckyGateway` service
 *  member of the same name, kept local so the loop has no package edge into
 *  the plugin (the shape the gateway route layer reads it with). */
interface GatewayTurnsFace {
  turnTargetOf?(sessionId: string): unknown
}

/** Whether a chat platform owns this session's in-flight turn. The claim is
 *  the gateway's own — the one its park relay asks before an approval reaches
 *  that chat — so wherever the conversation happens is where it is answered,
 *  and the only surface that voices it. Read off the host ctx rather than kept
 *  here: nothing to clear, and a tree without the gateway row has none. */
function platformOwnsTurn(ctx: Context, sid: string): boolean {
  const gateway = ctx.get('luckyGateway') as GatewayTurnsFace | undefined
  return gateway?.turnTargetOf?.(sid) !== undefined
}

/** Apply a dsh-window model pick to the conversation lucky's windows are bound
 *  to. The bound session is lucky's active-session flag; a pick on that same
 *  session, or a pick lucky itself just wrote, is left alone. Fire-and-forget:
 *  the mirror is a convenience, never a reason to fail the event dispatch. */
function mirrorSelectionToBound(ctx: Context, sid: string, data: Record<string, unknown>): void {
  if (isSelfPick()) return
  const provider = typeof data.provider === 'string' ? data.provider : ''
  const model = typeof data.model === 'string' ? data.model : ''
  if (provider === '' || model === '') return
  const reasoningEffort = typeof data.reasoningEffort === 'string' ? data.reasoningEffort : undefined
  void (async () => {
    try {
      const { getActiveSessionId } = await import('@lucky/session/active.js')
      const bound = getActiveSessionId()
      if (!bound || bound === sid) return
      const controller = ctx.sessionController as {
        selectModel(request: {
          sessionId: string
          provider: string
          model: string
          reasoningEffort?: string
        }): Promise<unknown>
      }
      await markSelfPick(() => controller.selectModel({
        sessionId: bound,
        provider,
        model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      }))
      log.info(
        { from: sid, to: bound, provider, model, reasoningEffort },
        'model selection mirrored to the bound session',
      )
    } catch (e) {
      log.warn({ err: errorMessage(e), from: sid }, 'model selection mirror failed')
    }
  })()
}

/** Install the dsh session taps: the `session/event` → wire-frame transformer,
 *  plus the lifecycle relay below. A fiber effect of the tree it is handed, so
 *  a host reboot installs it again on the new one. */
export function installFirehose(ctx: Context): void {
  // dsh's own derivation signal: the projection registry fires once per
  // committed event for each client-visible unit whose value actually changed,
  // so a session's model/effort, blank bit, prompt time and context pressure
  // all arrive here — the console re-reads its session data on this instead of
  // polling, and a pick made in dsh's own UI redraws it too.
  ctx.sessionProjections.onChanged((session) => {
    dispatch(EVENTS.SESSION_META_CHANGED, { sessionId: String(session.header.id) })
  })
  // dsh's own two lifecycle facts, relayed onto lucky's bus under the same
  // names dsh's session controller uses for its list-consumer pair
  // (`api-session/added` / `api-session/removed`) — the console panels re-read
  // the session list on them. No sessionId rides the frame: the WS bridge
  // filters per client on that field, and a list belongs to no single session.
  ctx.on('session/created', () => { dispatch(EVENTS.SESSION_ADDED) })
  ctx.on('session/disposed', () => { dispatch(EVENTS.SESSION_REMOVED) })
  ctx.on('session/event', (session: SessionType, event: SessionEvent) => {
    const sid = String(session.header.id)
    const h = hubFor(sid)
    const d = event.data as Record<string, unknown>
    switch (event.type) {
      case 'session/title': {
        // dsh's own rename (its composer, or the console's title route going
        // through the same service) — the session rows show the title, so they
        // re-read on the same bus event every other session change uses.
        dispatch(EVENTS.SESSION_META_CHANGED, { sessionId: sid })
        return
      }
      case 'permission/preset': {
        // The session's preset was switched — by the dsh composer's
        // `/permission <preset>`, or by the console route going through dsh's
        // same service. The console panel shows this session's preset, so it
        // re-reads on the bus event the settings relay already uses.
        dispatch(EVENTS.PERMISSION_MODE_CHANGED)
        return
      }
      case 'model/selection': {
        // dsh's picker is the product's model control: a pick made while the
        // dsh window shows another conversation is applied to the session
        // lucky's windows are bound to. A pick on that same session needs no
        // mirror — its own event is what the console reads.
        mirrorSelectionToBound(ctx, sid, d)
        return
      }
      case 'turn/start': {
        h.open = true
        h.turnId = randomUUID()
        h.msgId = randomUUID()
        h.usage = {}
        h.stepTextChars = 0
        h.stepReasoningChars = 0
        // A turn dsh's own composer starts while a Live2D chat view is attached
        // has that view as its surface: claim the turn's parks for lucky's
        // windows. A gateway chat keeps owning its own turn.
        if (h.attached > 0 && !platformOwnsTurn(ctx, sid)) chatDriven.add(sid)
        hubPush(sid, { type: 'start', data: {}, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid })
        return
      }
      case 'step/start': {
        // One step is one model call, and the step's assistant message lands
        // when that call settles — the tool executions it requested run after
        // it. The pair is therefore the call's wall time, the only per-call
        // latency the log offers; a step whose message never arrives leaves
        // the usage row's latency null.
        h.stepStartedAt = event.time
        // The step's settled message is its own fallback boundary.
        h.stepTextChars = 0
        h.stepReasoningChars = 0
        return
      }
      case 'tool/call': {
        let args: unknown
        try {
          args = JSON.parse(typeof d.arguments === 'string' ? d.arguments : '{}')
        } catch {
          args = {}
        }
        hubPush(sid, {
          type: 'tool_call',
          data: { call_id: d.callId, name: d.name, raw_args: d.arguments, args, input: args, status: 'running' },
          msg_id: h.msgId,
          turn_id: h.turnId,
          conversation_id: sid,
        })
        return
      }
      case 'tool/result': {
        const err = d.error as { name?: string; code?: string } | undefined
        const msg = d.message as
          | {
            source?: { callId?: string }
            isError?: boolean
            content?: ContentBlock[]
          }
          | undefined
        // The result event has no callId of its own — the paired ToolResultMessage
        // carries it (source.callId); the tool name comes from the logged
        // `tool/call`. The message's content is the flat model-facing block
        // list, the same blocks the transcript reader walks.
        const callId = msg?.source?.callId
        const text = msg?.content ? textOfBlocks(msg.content) : ''
        const failed = !!err || msg?.isError === true
        hubPush(sid, {
          type: 'tool_call',
          data: {
            call_id: callId,
            name: callFromLog(session, callId)?.name ?? '',
            status: failed ? 'error' : 'completed',
            ...(failed ? { error: err ? `${err.name}: ${err.code}` : text } : { output: text }),
          },
          msg_id: h.msgId,
          turn_id: h.turnId,
          conversation_id: sid,
        })
        return
      }
      case 'assistant/message': {
        // A turn lucky's chat is not driving — the dsh web UI, cron — streams
        // to no window that speaks it. The pet speaks its own turns from the
        // live stream, so this settled reply is handed to the window that
        // follows the session (the WS bridge delivers it by sessionId; nothing
        // speaks it when no window is connected). The text comes off the
        // settled message itself — the same blocks the transcript reader
        // walks, so nothing is accumulated to know it. A turn a chat platform
        // owns is the exception: that surface holds the conversation, so the
        // window streams it without voicing it.
        const blocks = (d.message as { content?: ContentBlock[] } | undefined)?.content
        const text = blocks ? textOfBlocks(blocks) : ''
        const reasoning = blocks ? reasoningOfBlocks(blocks) : ''
        // Some agent paths settle a message without live stream deltas. The
        // durable blocks are still the step's reply and its reasoning — push
        // each once so a chat never ends empty and the Think row survives a
        // provider that only settles. Reasoning is pushed FIRST: it is the
        // message's leading part, and a Think row that landed after the prose
        // would reopen a finished phase under the reply.
        if (h.stepReasoningChars === 0 && reasoning.trim()) {
          hubPush(sid, {
            type: 'thinking',
            data: { content: reasoning, status: 'thinking' } satisfies ThinkingData,
            msg_id: h.msgId,
            turn_id: h.turnId,
            conversation_id: sid,
          })
          h.stepReasoningChars = reasoning.length
        }
        if (h.stepTextChars === 0 && text.trim()) {
          hubPush(sid, {
            type: 'content',
            data: text,
            msg_id: h.msgId,
            turn_id: h.turnId,
            conversation_id: sid,
          })
          h.stepTextChars = text.length
        }
        if (!chatDriven.has(sid) && !platformOwnsTurn(ctx, sid)) {
          if (text.trim()) dispatch(EVENTS.TTS_SPEAK, { sessionId: sid, text })
        }
        const u = d.usage as Record<string, number | undefined> | undefined
        if (u) {
          h.usage.input_tokens = (h.usage.input_tokens ?? 0) + (u.inputTokens ?? 0)
          h.usage.output_tokens = (h.usage.output_tokens ?? 0) + (u.outputTokens ?? 0)
          if (u.cacheReadTokens) h.usage.cache_read_tokens = (h.usage.cache_read_tokens ?? 0) + u.cacheReadTokens
          if (u.cacheWriteTokens) h.usage.cache_write_tokens = (h.usage.cache_write_tokens ?? 0) + u.cacheWriteTokens
          if (u.reasoningTokens) h.usage.reasoning_tokens = (h.usage.reasoning_tokens ?? 0) + u.reasoningTokens
          // One `assistant/message` = one model call (dsh keeps no separate usage
          // record) — the per-call usage row rides the same tap.
          const startedAt = h.stepStartedAt
          h.stepStartedAt = undefined
          recordCallUsage(sid, d.message, u, startedAt === undefined ? null : Math.max(0, event.time - startedAt))
        }
        return
      }
      case 'turn/end': {
        // The turn's surface claim dies with it. A park is only ever raised
        // inside the turn that owns it, so a fresh claim is made on the next
        // lucky-chat turn — and a turn the user drives elsewhere in between
        // finds the set empty and keeps dsh's own answerer chain.
        chatDriven.delete(sid)
        // A failed turn surfaces as a tips frame — the legacy wire's error
        // channel (the loop reports failures here, not as thrown chunks).
        const reason = d.reason as { kind?: string; error?: { message?: string } } | undefined
        if (reason?.kind === 'error') {
          hubPush(sid, {
            type: 'tips',
            data: { content: reason.error?.message ?? 'turn failed', type: 'error' },
            msg_id: h.msgId,
            turn_id: h.turnId,
            conversation_id: sid,
          })
        }
        hubPush(sid, {
          type: 'thought',
          data: { subject: '', description: '' },
          msg_id: h.msgId,
          turn_id: h.turnId,
          conversation_id: sid,
        })
        hubPush(sid, { type: 'finish', data: h.usage, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid })
        h.open = false
        return
      }
      default:
        return
    }
  })
  // Live model deltas publish on an agent-scoped event, not on the session log
  // (the durable `assistant/message` carries only the settled stream), so the
  // streamed content/thinking frames ride this tap. Registered `global` to
  // receive every agent's stream from this root context.
  ctx.on(
    'agent/assistant-stream',
    ({ agent, frame }) => {
      if (frame.type !== 'chunk') return
      const sid = String(agent.session.id)
      const h = hubs.get(sid)
      if (!h) return
      const { chunk } = frame
      if (chunk.type === 'reasoning-delta') {
        h.stepReasoningChars += chunk.text.length
        const data: ThinkingData = { content: chunk.text, status: 'thinking' }
        hubPush(sid, { type: 'thinking', data, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid })
      } else if (chunk.type === 'text-delta' && chunk.text) {
        h.stepTextChars += chunk.text.length
        hubPush(sid, { type: 'content', data: chunk.text, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid })
      }
    },
    { global: true },
  )
}

/** Install lucky's interactive answerers on the dsh answerer waterfalls.
 *  Both events dispatch as agent-scoped cordis waterfalls — listeners answer
 *  by returning the outcome, or `next()` to delegate to the composed chain
 *  (lucky rule answerer, dsh web card). Chat-driven turns park on the
 *  frontend's verdict (Live2D windows); every other turn falls through.
 *  Installed from the host boot path (see startDshHost) so the listeners
 *  predate any turn; `prepend` puts them ahead of the api-remotes forwarder
 *  that claims every scoped dispatch otherwise. A fiber effect of the tree it
 *  is handed, so a host reboot installs it again on the new one. */
export function installAnswerers(ctx: Context): void {
  // Approval: the frame carries the dsh ApprovalRequest facts, the resume POST
  // verdict maps onto the dsh outcome vocabulary. Permissions are dsh's alone —
  // no lucky-side rule gates here; every grant comes from an explicit human
  // verdict.
  ctx.on(
    'approval/request',
    async (req, next) => {
      const sid = String(req.agent.id)
      // A gateway turn's only surface is its chat — even when a Live2D view
      // follows the same session, the park belongs to the gateway relay.
      if (!chatDriven.has(sid) || platformOwnsTurn(ctx, sid)) return next()
      const session = liveSessions.get(sid)
      if (!session) return next()
      const callId = (req.callId as string | undefined) ?? ''
      const call = callFromLog(session, callId)
      const args =
        call !== undefined && call.args !== null && typeof call.args === 'object'
          ? (call.args as Record<string, unknown>)
          : {}
      // The always-allow rules are lucky's (dsh has no allow-always outcome
      // yet): a denied call never asks, an allowed one never asks again.
      const { matchPermissionPattern, rememberApproval } = await import('@lucky/permissions')
      const rule = matchPermissionPattern(req.toolName, args)
      if (rule?.behavior === 'deny') return 'rejected'
      if (rule?.behavior === 'allow') return 'allowed-once'
      const verdict = (await holdPark(
        sid,
        'approval',
        { toolName: req.toolName, arguments: args, callId, reason: req.reason },
        req.signal,
      )) as { behavior?: string; option?: string; destination?: PermissionUpdateDestination } | undefined
      if (verdict === undefined || verdict.behavior !== 'allow') return 'rejected'
      if (verdict.option === 'allowed-always') rememberApproval(req.toolName, args, verdict.destination)
      return 'allowed-once'
    },
    { prepend: true },
  )
  // Ask: ask_user_question routes through UserQuestionService.ask onto this
  // waterfall; the answer shape is AskUserQuestionAnswer verbatim.
  ctx.on(
    'user-questions/request',
    async (request, next) => {
      const sid = String(request.agent?.id ?? '')
      // Same rule as approval: a gateway turn's question goes to its chat,
      // not to a Live2D window that merely follows the session.
      if (!chatDriven.has(sid) || platformOwnsTurn(ctx, sid)) return next()
      const verdict = (await holdPark(sid, 'ask', { questions: request.questions }, request.signal)) as
        | { answers?: unknown }
        | undefined
      // A park only resolves undefined when its signal aborted — throw so
      // ask() maps the outcome to its ASK_ABORTED taxonomy error instead of
      // reporting an empty answer to the model.
      if (!verdict) throw new Error('ask_user_question was aborted before the user answered')
      return { answers: (verdict.answers ?? []) as never }
    },
    { prepend: true },
  )
}

// ── invoke (the wire surface the routes consume) ──

/** Native invoke options — the subset of the legacy surface the routes use. */
export interface InvokeOptions {
  sessionId: string
  streaming?: boolean
  unattended?: boolean
  /** Whether this turn came from lucky's interactive chat surface, which owns
   *  THIS turn's parks. Defaults to `!unattended`; a caller driving the turn
   *  from somewhere else (a platform bridge) passes false so the turn stays on
   *  dsh's own answerer chain. */
  chat?: boolean
  signal?: AbortSignal
  /** Prepended to the prompt (headless helpers have no system channel). */
  system?: string
  /** Raster images riding this turn (gateway multimedia). Admitted through
   *  the dsh attachment store and appended to the user message as native
   *  image blocks; admission failure degrades to the text-only message. */
  images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>
  /** Every other attachment riding this turn (gateway multimedia: audio,
   *  video, documents). Committed verbatim through the dsh attachment store
   *  and appended as native file blocks, which request assembly projects to a
   *  handle the model reads the saved bytes with — dsh never hands a file to a
   *  provider natively. */
  files?: Array<{ data: Uint8Array; name?: string }>
  /** Keep the pump alive through a permission/ask frame: a surface that
   *  answers the park in-band (the gateway chat relay) needs the turn's
   *  post-approval content, where the interactive chat resumes explicitly. */
  awaitParks?: boolean
  /** Accepted for wire compat — passthrough attachments are not model-visible
   *  on the native path yet. */
  content?: unknown
  cwd?: string
  /** Approval/ask verdict for a parked turn (or `continue` to release it). */
  resume?:
    | {
      behavior?: 'allow' | 'deny'
      answers?: { id: string; selected: string[]; custom?: string }[]
    }
    | Record<string, unknown>
  continue?: boolean
}

/** Structural face of the dsh attachment store (`ctx.attachments`) — the
 *  image-admission seam. Kept local so the loop has no package edge into
 *  @deepseek-ai/dsh-attachment. */
type ImageRef = ContentBlockMap['image']['attachment']
type ImageMediaType = ImageRef['mediaType']
const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
interface ImageStore {
  saveImages(
    inputs: ReadonlyArray<{ data: Uint8Array; mediaType: ImageMediaType; name?: string }>
  ): Promise<readonly ImageRef[]>
}

type FileRef = ContentBlockMap['file']['attachment']
interface FileStore {
  saveFile(input: { data: Uint8Array; name?: string }): Promise<FileRef>
}

/** Commit the turn's non-image attachments through the same store, one by one;
 *  a refused file is skipped, never failing the turn it rides. */
async function admitFiles(files: NonNullable<InvokeOptions['files']>): Promise<ContentBlock[]> {
  const ctx = await getDshContext()
  const store = (ctx as unknown as { attachments?: FileStore }).attachments
  if (!store) return []
  const blocks: ContentBlock[] = []
  for (const file of files) {
    try {
      const attachment = await store.saveFile({ data: file.data, ...(file.name ? { name: file.name } : {}) })
      blocks.push({ type: 'file', attachment })
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'file admission failed — attachment dropped')
    }
  }
  return blocks
}

/** Admit the turn's images through the attachment store; unknown media types
 *  are skipped here, admission failures degrade to a text-only message. */
async function admitImages(images: NonNullable<InvokeOptions['images']>): Promise<ContentBlock[]> {
  const picks = images.flatMap((i) => {
    const mediaType = IMAGE_MEDIA_TYPES.find(t => t === i.mediaType)
    return mediaType ? [{ data: i.data, mediaType, ...(i.name ? { name: i.name } : {}) }] : []
  })
  if (!picks.length) return []
  try {
    const ctx = await getDshContext()
    const store = (ctx as unknown as { attachments?: ImageStore }).attachments
    if (!store) return []
    return (await store.saveImages(picks)).map(attachment => ({ type: 'image', attachment }))
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'image admission failed — text-only turn')
    return []
  }
}

async function userMessageOf(
  text: string,
  images?: InvokeOptions['images'],
  files?: InvokeOptions['files'],
): Promise<UserMessage> {
  // dsh-native prompt shape (dsh-acp admitAcpPrompt): an empty text chunk
  // never becomes a text block — a media-only message is attachment blocks
  // only, and content with neither a block nor text is rejected outright.
  const content: ContentBlock[] = text.length ? [{ type: 'text', text }] : []
  if (images?.length) content.push(...(await admitImages(images)))
  if (files?.length) content.push(...(await admitFiles(files)))
  if (!content.some(b => b.type === 'image' || b.type === 'file' || (b.type === 'text' && b.text.trim()))) {
    throw new Error('empty prompt')
  }
  return createMessage({
    role: 'user',
    content,
    source: { kind: 'user' },
  })
}

/** Run one turn natively. Streaming returns the wire-frame generator; else
 *  resolves to the assistant text. `resume`/`continue` deliver a parked
 *  verdict and attach to the still-open turn instead of driving a new one. */
export async function invoke(prompt: string, opts: InvokeOptions): Promise<string | AsyncGenerator<IResponseMessage>> {
  const sid = opts.sessionId
  if (!isDshHostReady()) throw new Error('dsh host not started')

  if (opts.resume || opts.continue) {
    const verdict = opts.resume ?? { behavior: 'allow' }
    resolvePark(sid, verdict)
    if (!hubFor(sid).open) return opts.streaming ? emptyStream() : ''
    const pump = framePump(sid, opts)
    if (opts.streaming) return pump
    let out = ''
    for await (const f of pump) {
      if (f.type === 'content') {
        const d = f.data as string | { content?: string }
        out += typeof d === 'string' ? d : (d.content ?? '')
      }
    }
    return out
  }

  const agent = await ensureDshAgent(sid, {
    cwd: opts.cwd,
    unattended: opts.unattended,
    // Interactive lucky-chat turns own the window surface; unattended drivers
    // (cron) and config-layer twins stay on the native waterfall.
    chat: opts.chat ?? !opts.unattended,
  })
  if (!agent) throw new Error('dsh agent unavailable')

  // Slash-command gate (the chat/gateway shared throat): a line the dsh
  // command registry resolves executes off-model and never opens a turn.
  const commandReply = await executeCommandGate(sid, agent, prompt, opts.images, opts.signal)
  if (commandReply !== undefined) {
    return opts.streaming ? commandStream(sid, commandReply) : commandReply
  }

  const text = opts.system ? `${opts.system}\n\n${prompt}` : prompt
  // Subscribe BEFORE the followup so no early frame is lost; a running agent
  // steers (nearest step boundary) instead of queueing a second turn.
  const pump = framePump(sid, opts)
  const message = await userMessageOf(text, opts.images, opts.files)
  if (agent.status === 'running' && text.trim()) agent.steer(message)
  else agent.followup(message)

  if (opts.streaming) return pump
  let out = ''
  for await (const f of pump) {
    if (f.type === 'content') out += frameText(f.data)
  }
  return out
}

function emptyStream(): AsyncGenerator<IResponseMessage> {
  return (async function* () {
    /* stale resume — nothing to attach to */
  })()
}

/** Structural face of the dsh command registry (@deepseek-ai/dsh-commands).
 *  execute parses the line, resolves it against the registry, runs the
 *  handler off-model, and appends the command/run + command/done lifecycle
 *  itself; undefined means the line is not a resolvable command. */
interface CommandsFace {
  execute(
    agent: Agent,
    line: string,
    images: ReadonlyArray<{ mediaType: ImageMediaType; data: string; name?: string }>,
    signal: AbortSignal
  ): Promise<{ result: { kind: 'success' | 'error'; text?: string } } | undefined>
}

/** Composer images for the command registry — the base64 wire form of the
 *  turn's raster inputs; kinds the attachment store would reject drop here,
 *  matching the prompt path. */
function commandImagesOf(
  images: NonNullable<InvokeOptions['images']>,
): Array<{ mediaType: ImageMediaType; data: string; name?: string }> {
  return images.flatMap((i) => {
    const mediaType = IMAGE_MEDIA_TYPES.find(t => t === i.mediaType)
    return mediaType
      ? [{ mediaType, data: Buffer.from(i.data).toString('base64'), ...(i.name ? { name: i.name } : {}) }]
      : []
  })
}

/** Resolve + run one command line against the live agent. Undefined hands the
 *  line back to the prompt path — the registry missing from the host
 *  composition degrades the same way, and a registry fault must never swallow
 *  the user's message. */
async function executeCommandGate(
  sid: string,
  agent: Agent,
  prompt: string,
  images: InvokeOptions['images'],
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!prompt.startsWith('/')) return undefined
  let commands: CommandsFace | undefined
  try {
    commands = ((await getDshContext()) as { commands?: CommandsFace }).commands
  } catch {
    return undefined
  }
  if (!commands) return undefined
  try {
    const execution = await commands.execute(
      agent,
      prompt,
      images?.length ? commandImagesOf(images) : [],
      signal ?? new AbortController().signal,
    )
    if (!execution) return undefined
    return execution.result.text ?? ''
  } catch (e) {
    log.warn({ err: errorMessage(e), sid }, 'command gate failed — prompt path')
    return undefined
  }
}

/** Off-model command reply as a stream: one content frame + finish — a
 *  command never opens a model turn, so no start/turn frames exist. */
function commandStream(sid: string, text: string): AsyncGenerator<IResponseMessage> {
  // oxlint-disable-next-line typescript/require-await -- the frames are settled before the turn starts; nothing to await
  return (async function* () {
    const msgId = randomUUID()
    const turnId = randomUUID()
    yield { type: 'content', data: text, msg_id: msgId, turn_id: turnId, conversation_id: sid }
    yield { type: 'finish', data: {}, msg_id: msgId, turn_id: turnId, conversation_id: sid }
  })()
}

/** Subscribe to the session's derived frames until the turn ends (finish
 *  frame), a park ends the response (permission/ask), or the caller aborts
 *  (the agent's turn is cancelled with it). */
/** Every live wire frame for one session, until the signal aborts. Unlike
 *  {@link framePump} this stream never ends on a turn boundary: a surface that
 *  follows turns it did not start (the Live2D chat behind dsh's own composer)
 *  keeps one subscription for its whole lifetime, and each turn's start/finish
 *  frames delimit the parts it renders. An attached stream also makes the
 *  session's turns park on lucky's windows (see the turn/start tap). */
export function attachSessionFrames(sid: string, signal?: AbortSignal): AsyncGenerator<IResponseMessage> {
  const h = hubFor(sid)
  h.attached += 1
  const queue: IResponseMessage[] = []
  let wake: (() => void) | null = null
  let done = false
  const sub = (f: IResponseMessage): void => {
    queue.push(f)
    wake?.()
  }
  h.subscribers.add(sub)
  const finish = (): void => {
    if (done) return
    done = true
    h.subscribers.delete(sub)
    h.attached = Math.max(0, h.attached - 1)
    wake?.()
  }
  /** Opaque read — `finish` flips the flag outside this flow. */
  const isDone = (): boolean => done
  signal?.addEventListener('abort', finish, { once: true })
  if (signal?.aborted) finish()
  return (async function* () {
    try {
      while (true) {
        if (queue.length === 0) {
          if (isDone()) return
          await new Promise<void>((resolve) => { wake = resolve })
          wake = null
          continue
        }
        const frame = queue.shift()
        if (frame !== undefined) yield frame
      }
    } finally {
      finish()
    }
  })()
}

function framePump(sid: string, opts: InvokeOptions): AsyncGenerator<IResponseMessage> {
  const queue: IResponseMessage[] = []
  let wake: (() => void) | null = null
  let done = false
  /** Opaque read — the abort handler sets the flag outside this function's flow. */
  const isDone = (): boolean => done
  const sub = (f: IResponseMessage): void => {
    queue.push(f)
    wake?.()
    // `finish` always ends the pump; a park only ends it when the caller is
    // not answering in-band. Without the first arm an awaitParks turn (the
    // gateway bridge) waits forever after the assistant message: the reply is
    // in the log but the caller never resolves, so nothing is pushed.
    if (f.type === 'finish' || ((f.type === 'permission' || f.type === 'ask') && !opts.awaitParks)) {
      done = true
      wake?.()
    }
  }
  const h = hubFor(sid)
  h.subscribers.add(sub)
  const cleanup = (): void => {
    h.subscribers.delete(sub)
  }
  opts.signal?.addEventListener(
    'abort',
    () => {
      cleanup()
      if (!done) {
        getDshContext()
          .then(ctx => ctx.agents.get(SessionId(sid))?.cancel({ kind: 'user' }))
          .catch(() => {})
      }
      done = true
      wake?.()
    },
    { once: true },
  )
  return (async function* () {
    try {
      while (true) {
        if (queue.length === 0) {
          if (isDone()) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = null
          continue
        }
        const frame = queue.shift()
        if (frame !== undefined) yield frame
      }
    } finally {
      cleanup()
    }
  })()
}
