/** Native dsh agent driver — lucky has no loop of its own. Sessions are
 *  registered on ctx.agents (created/resumed through the upstream AgentLoop
 *  factory), turns are driven with followup/steer, and the chat wire frames
 *  (start/content/thinking/tool_call/finish) are DERIVED from the session's
 *  `session/event` firehose. The SSE contract is unchanged: only the event
 *  source moved from the removed QueryEngine pipe to the dsh session log. */
import { randomUUID } from 'crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent';
import { SessionId, type Session as SessionType, type SessionEvent } from '@deepseek-ai/dsh-session';
import { createMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import type {} from '@deepseek-ai/dsh-user-questions';
import { zodToJsonSchema } from 'zod-to-json-schema';
import logger from '../utils/logger.js';
import { getDshContext, isDshHostReady } from './host.js';
import { loadConfig } from '../config/index.js';
import { getEffectiveModelConfig } from '../services/providers/providers.js';
import { extractToolMeta } from '../tools/meta.js';
import { writeUsageRow } from '../services/usage/store.js';
import { computeCallCost } from '../services/usage/cost.js';
import type { IResponseMessage, FinishUsage, ThinkingData } from '../agents/wire.js';

const log = logger('dsh-loop');

/** Sessions driven through this module (chat / openai routes). The approval
 *  answerer parks THESE sessions on the frontend's verdict (window surface);
 *  every other session's parks fall through to the composed answerer chain
 *  (dsh inline card). Unattended drivers set the session approval policy to
 *  `never` and never park at all. */
const chatDriven = new Set<string>();

/** Live sessions established by this module, by lucky session id — the sync
 *  face fs.ts / read.ts / interaction.ts read (the dsh store has no sync get). */
const liveSessions = new Map<string, SessionType>();

/** Live agent handles owned by this module, by session id — the disposer
 *  capability ctx.agents.create/resume returned (session delete path). */
const handles = new Map<string, AgentHandle>();

/** Interactive park waiting on the frontend verdict (window surface). */
interface PendingPark {
  kind: 'approval' | 'ask';
  resolve: (verdict: unknown) => void;
  settle: () => void;
}
const pendingParks = new Map<string, PendingPark>();

/** Whether `sid` is driven through this module (chat-originated). */
export function isChatDrivenSession(sid: string): boolean {
  return chatDriven.has(sid);
}

/** The live dsh session for a lucky session id (null when the host is down
 *  or the session was never established). */
export function getDshSession(sid: string): SessionType | null {
  return liveSessions.get(sid) ?? null;
}

// ── agent lifecycle ──

/** Agent options for one session: its own bound route ("provider/model" +
 *  explicit reasoning effort) when the log carries one, else lucky's
 *  configured primary route. The loop seeds its first request from these
 *  options and only honours a persisted effort when the routes match, so
 *  options must name the session's route — not the global default. */
async function agentOptionsFor(sid: string): Promise<AgentOptions> {
  try {
    const { getSession, splitModelId } = await import('../services/session/config.js');
    const s = await getSession(sid);
    if (s && s.config.model) {
      const { provider, model } = await splitModelId(s.config.model);
      if (provider && model) {
        return {
          provider,
          model,
          ...(s.config.effort && s.config.effort !== 'auto' ? { reasoningEffort: s.config.effort as never } : {}),
        };
      }
    }
  } catch {
    /* session fold unreadable — the global default stands */
  }
  try {
    const modelId = loadConfig().defaults?.model?.primary ?? '';
    const cfg = getEffectiveModelConfig(modelId);
    const bare = modelId.includes('/') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId;
    if (cfg?.provider && bare) return { provider: cfg.provider, model: bare };
    const [p, m] = modelId.split('/');
    if (p && m) return { provider: p, model: m };
  } catch {
    /* config unreadable — the caller's values stand on their own */
  }
  return {};
}

/** Convert one request passthrough tool (client-executed; e.g.
 *  live2d_expression) to a dsh ToolDefinition whose body returns the stub —
 *  the model sees the schema, the frontend sees the tool_call frames and
 *  executes client-side on them. */
function passthroughDefinition(def: {
  type?: string;
  function?: { name: string; description?: string; parameters?: any };
  name?: string;
  description?: string;
  input_schema?: any;
}): ToolDefinition {
  const { name, description, schema } = extractToolMeta(def);
  let parameters: Record<string, unknown> = { type: 'object', properties: {} };
  try {
    const { $schema: _drop, ...rest } = zodToJsonSchema(schema as never, { target: 'openApi3' }) as Record<
      string,
      unknown
    >;
    void _drop;
    parameters = rest;
  } catch {
    /* open schema fallback */
  }
  return {
    name,
    description: description || '',
    parameters,
    output: {
      schema: {},
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value ?? '') }],
    },
    execute: async () => `${name} (executed client-side via SSE)`,
  };
}

/** Hold one interactive park open until the frontend verdict (resume POST) or
 *  the request signal settles it. Emits the park frame to attached streams. */
function holdPark(sid: string, kind: 'approval' | 'ask', payload: unknown, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve) => {
    const park: PendingPark = {
      kind,
      resolve,
      settle: () => {
        if (pendingParks.get(sid) === park) pendingParks.delete(sid);
      },
    };
    pendingParks.set(sid, park);
    hubFor(sid);
    hubPush(sid, parkFrame(sid, kind, payload));
    const onAbort = (): void => {
      park.settle();
      resolve(undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Deliver the frontend's verdict to the pending park (resume POST path).
 *  Returns false when nothing is parked. */
export function resolvePark(sid: string, verdict: unknown): boolean {
  const park = pendingParks.get(sid);
  if (!park) return false;
  park.settle();
  park.resolve(verdict);
  return true;
}

/** Build the client-facing park frame — the dsh-native park payload straight
 *  through: approval = the ApprovalRequest facts (toolName/arguments/callId/
 *  reason), ask = the AskUserQuestionItem list verbatim. The OS popup renders
 *  the same content the dsh inline card would. */
function parkFrame(sid: string, kind: 'approval' | 'ask', payload: unknown): IResponseMessage {
  const h = hubFor(sid);
  const base = { msg_id: h.msgId || randomUUID(), conversation_id: sid, turn_id: h.turnId || undefined };
  return { type: kind === 'ask' ? 'ask' : 'permission', data: payload, ...base };
}

/** Look up a tool call's logged name + arguments — the result event carries
 *  only the message (whose source/block restate the callId), so identity and
 *  tool name are recovered from the paired `tool/call` log entry. */
function callFromLog(session: SessionType, callId?: string): { name: string; args: unknown } | undefined {
  if (!callId) return undefined;
  const events = session.snapshotEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as { type: string; data?: { callId?: string; name?: string; arguments?: string } };
    if (e.type === 'tool/call' && e.data?.callId === callId) {
      let args: unknown;
      try {
        args = JSON.parse(e.data.arguments ?? '{}');
      } catch {
        args = undefined;
      }
      return { name: e.data.name ?? '', args };
    }
  }
  return undefined;
}

/** Agent-scope extras for sessions established here: the request's client
 *  passthrough tools. Registered through the factory's setup hook, so they
 *  exist before the first prompt assembly. */
function scopedSetup(sid: string, tools: unknown[]): (agentCtx: Context) => Promise<void> {
  return async (agentCtx: Context): Promise<void> => {
    for (const def of tools) {
      const d = passthroughDefinition(def as Record<string, never>);
      if (!agentCtx.tools.get(d.name)) agentCtx.tools.register(d);
    }
  };
}

interface PresetService {
  resolve(id?: string): Promise<{ id: string }>;
  mount(agentCtx: Context, id: string): Promise<void>;
}

/** Structural face of the dsh permission-preset service: the native write
 *  path for a session's permission knobs (records the `permission/preset`
 *  event, then persists each knob through its canonical setter). Used over
 *  the bare approval setter so the permission projection folds to a stock
 *  preset instead of `custom`. */
interface PermissionPresets {
  set(session: SessionType, name: string): void;
}

/** Compose the session's agent world the same way the dsh web app does: the
 *  default agent preset's composition carries the tool catalog and prompt
 *  sections — without this mount a factory-created session sees only
 *  root-registered tools. */
async function composePreset(
  ctx: Context,
  sid: string,
  tools: unknown[]
): Promise<{ presetId?: string; setup: (agentCtx: Context) => Promise<void> }> {
  const presets = ctx.get('agentPresets') as PresetService | undefined;
  const base = scopedSetup(sid, tools);
  if (!presets) return { setup: base };
  try {
    const resolved = await presets.resolve(undefined);
    return {
      presetId: resolved.id,
      setup: async (agentCtx) => {
        await base(agentCtx);
        await presets.mount(agentCtx, resolved.id);
      },
    };
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'agent preset resolve failed — host composition only');
    return { setup: base };
  }
}

/** Ensure the session's native agent exists (resume the persisted log, else
 *  create) and return it. Null when the host is down or establishment
 *  failed — headless callers degrade, the chat path throws. */
export async function ensureDshAgent(
  sid: string,
  opts: { cwd?: string; tools?: unknown[]; unattended?: boolean; permissionPreset?: string } = {}
): Promise<Agent | null> {
  if (!isDshHostReady()) return null;
  const ctx = await getDshContext();
  const existing = ctx.agents.get(SessionId(sid));
  if (existing) {
    liveSessions.set(sid, existing.session);
    chatDriven.add(sid);
    return existing;
  }
  const agentOptions = await agentOptionsFor(sid);
  const cwd = opts.cwd ?? process.cwd();
  const { presetId, setup } = await composePreset(ctx, sid, opts.tools ?? []);
  try {
    let handle: AgentHandle;
    try {
      handle = await ctx.agents.resume({ resumeSessionId: SessionId(sid), agentOptions, setup });
    } catch {
      handle = await ctx.agents.create({
        sessionId: SessionId(sid),
        meta: { cwd, ...(presetId ? { agentPreset: presetId } : {}) },
        agentOptions,
        setup,
      });
    }
    log.info({ sid, tools: ctx.tools.schemas().map((t: { name: string }) => t.name) }, 'DEBUG native agent tools');
    handles.set(sid, handle);
    liveSessions.set(sid, handle.agent.session);
    // Headless runs never prompt: deterministic rejections, no waterfall.
    // A requested preset rides the native permission-preset write path —
    // it records `permission/preset` and persists BOTH knobs, so the
    // permission projection folds to a stock preset instead of `custom`
    // (bare setApprovalPolicy leaves sandbox at its default and no table
    // entry matches). Falls back to the bare setter when the service is
    // absent or the name is not in the table — the headless guarantee
    // (approval never) must hold either way.
    if (opts.unattended) {
      const presets = ctx.get('permissionPresets') as PermissionPresets | undefined;
      if (opts.permissionPreset && presets) {
        try {
          presets.set(handle.agent.session, opts.permissionPreset);
        } catch (e) {
          log.warn(
            { err: (e as Error)?.message, sid, preset: opts.permissionPreset },
            'permission preset set failed — bare approval fallback'
          );
          setApprovalPolicy(handle.agent.session, 'never');
        }
      } else {
        setApprovalPolicy(handle.agent.session, 'never');
      }
    }
    chatDriven.add(sid);
    return handle.agent;
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'ensure dsh agent failed');
    return null;
  }
}

/** Tear down ONE session's live agent (registry entry + store entry) — the
 *  lucky delete path calls this so a removed session does not linger in dsh. */
export function disposeDshTwin(sid: string): void {
  chatDriven.delete(sid);
  pendingParks.delete(sid);
  hubs.delete(sid);
  liveSessions.delete(sid);
  const handle = handles.get(sid);
  handles.delete(sid);
  if (!handle) return;
  handle.dispose().catch((e: unknown) => log.warn({ err: (e as Error)?.message, sid }, 'dispose dsh agent failed'));
}

// ── wire-frame derivation (session events → lucky SSE contract) ──

interface HubState {
  turnId: string;
  msgId: string;
  open: boolean;
  usage: FinishUsage;
  subscribers: Set<(f: IResponseMessage) => void>;
}

/** Live turn wire state per session — minted on turn/start, cleared on
 *  turn/end, so a mid-turn attach (resume stream) reuses the same ids. */
const hubs = new Map<string, HubState>();

function hubFor(sid: string): HubState {
  let h = hubs.get(sid);
  if (!h) {
    h = { turnId: '', msgId: '', open: false, usage: {}, subscribers: new Set() };
    hubs.set(sid, h);
  }
  return h;
}

function hubPush(sid: string, frame: IResponseMessage): void {
  const h = hubs.get(sid);
  if (!h) return;
  for (const sub of h.subscribers) {
    try {
      sub(frame);
    } catch {
      /* a dead subscriber never blocks the others */
    }
  }
}

/** Fire-and-forget per-LLM-call usage row (hermes-parity global store). dsh's
 *  TokenUsage is DISJOINT — `inputTokens` is uncached input, cache rides the
 *  sibling fields — while the store wants TOTAL input with per-call costs, so
 *  the buckets re-add here. Best-effort: a failure never reaches the firehose. */
function recordCallUsage(sid: string, message: unknown, u: Record<string, number>): void {
  try {
    const src = (message as { source?: { provider?: string; model?: string }; id?: string })?.source ?? {};
    const model = typeof src.model === 'string' && src.model ? src.model : null;
    const fresh = u.inputTokens ?? 0;
    const output = u.outputTokens ?? 0;
    const cacheRead = u.cacheReadTokens ?? 0;
    const cacheWrite = u.cacheWriteTokens ?? 0;
    writeUsageRow(sid, {
      messageId: String((message as { id?: string })?.id ?? ''),
      createdAt: Date.now(),
      totalTokens: u.totalTokens ?? fresh + output + cacheRead + cacheWrite,
      inputTokens: fresh + cacheRead + cacheWrite,
      outputTokens: output,
      cacheRead,
      cacheWrite,
      reasoningTokens: u.reasoningTokens ?? null,
      model,
      provider: model ? (getEffectiveModelConfig(model)?.provider ?? src.provider ?? null) : null,
      latencyMs: null,
      statusCode: 200,
      inputTokenSemantics: 1,
      ...computeCallCost(model, fresh, output, cacheRead, cacheWrite),
      task: 'main',
    });
  } catch {
    /* audit-only — a usage write never blocks a turn */
  }
}

let firehoseInstalled = false;
/** Install the session/event → wire-frame transformer (once per process). */
export function installFirehose(ctx: Context): void {
  if (firehoseInstalled) return;
  firehoseInstalled = true;
  ctx.on('session/event', (session: SessionType, event: SessionEvent) => {
    const sid = String(session.header.id);
    const h = hubFor(sid);
    const d = event.data as Record<string, unknown>;
    switch (event.type) {
      case 'turn/start': {
        h.open = true;
        h.turnId = randomUUID();
        h.msgId = randomUUID();
        h.usage = {};
        hubPush(sid, { type: 'start', data: {}, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid });
        return;
      }
      case 'assistant/chunk': {
        const chunk = d.chunk as { type?: string; text?: string };
        if (chunk?.type === 'reasoning-delta') {
          const data: ThinkingData = { content: chunk.text ?? '', status: 'thinking' };
          hubPush(sid, { type: 'thinking', data, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid });
        } else if (chunk?.text) {
          hubPush(sid, {
            type: 'content',
            data: chunk.text,
            msg_id: h.msgId,
            turn_id: h.turnId,
            conversation_id: sid,
          });
        }
        return;
      }
      case 'tool/call': {
        let args: unknown;
        try {
          args = JSON.parse(String(d.arguments ?? '{}'));
        } catch {
          args = {};
        }
        hubPush(sid, {
          type: 'tool_call',
          data: { call_id: d.callId, name: d.name, raw_args: d.arguments, args, input: args, status: 'running' },
          msg_id: h.msgId,
          turn_id: h.turnId,
          conversation_id: sid,
        });
        return;
      }
      case 'tool/result': {
        const err = d.error as { name?: string; code?: string } | undefined;
        const msg = d.message as
          | {
              source?: { callId?: string };
              content?: Array<{
                toolCallId?: string;
                isError?: boolean;
                content?: Array<{ type?: string; text?: string }>;
              }>;
            }
          | undefined;
        // The result event has no callId of its own — the paired ToolResultMessage
        // carries it (source.callId, restated on the tool-result block); the tool
        // name comes from the logged `tool/call`.
        const callId = (msg?.source?.callId ?? msg?.content?.[0]?.toolCallId) as string | undefined;
        const text = (msg?.content?.[0]?.content ?? [])
          .map((b) => (typeof b?.text === 'string' ? b.text : ''))
          .join('');
        const failed = !!err || msg?.content?.[0]?.isError === true;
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
        });
        return;
      }
      case 'assistant/message': {
        const u = d.usage as Record<string, number> | undefined;
        if (u) {
          h.usage.input_tokens = (h.usage.input_tokens ?? 0) + (u.inputTokens ?? 0);
          h.usage.output_tokens = (h.usage.output_tokens ?? 0) + (u.outputTokens ?? 0);
          if (u.cacheReadTokens) h.usage.cache_read_tokens = (h.usage.cache_read_tokens ?? 0) + u.cacheReadTokens;
          if (u.cacheWriteTokens) h.usage.cache_write_tokens = (h.usage.cache_write_tokens ?? 0) + u.cacheWriteTokens;
          if (u.reasoningTokens) h.usage.reasoning_tokens = (h.usage.reasoning_tokens ?? 0) + u.reasoningTokens;
          // One `assistant/message` = one model call (dsh keeps no separate usage
          // record) — the per-call usage row rides the same tap.
          recordCallUsage(sid, d.message, u);
        }
        return;
      }
      case 'turn/end': {
        // A failed turn surfaces as a tips frame — the legacy wire's error
        // channel (the loop reports failures here, not as thrown chunks).
        const reason = d.reason as { kind?: string; error?: { message?: string } } | undefined;
        if (reason?.kind === 'error') {
          hubPush(sid, {
            type: 'tips',
            data: { content: reason.error?.message ?? 'turn failed', type: 'error' },
            msg_id: h.msgId,
            turn_id: h.turnId,
            conversation_id: sid,
          });
        }
        hubPush(sid, {
          type: 'thought',
          data: { subject: '', description: '' },
          msg_id: h.msgId,
          turn_id: h.turnId,
          conversation_id: sid,
        });
        hubPush(sid, { type: 'finish', data: h.usage, msg_id: h.msgId, turn_id: h.turnId, conversation_id: sid });
        h.open = false;
        return;
      }
      default:
        return;
    }
  });
}

let answerersInstalled = false;
/** Install lucky's interactive answerers on the dsh answerer waterfalls.
 *  Both events dispatch as agent-scoped cordis waterfalls — listeners answer
 *  by returning the outcome, or `next()` to delegate to the composed chain
 *  (lucky rule answerer, dsh web card). Chat-driven sessions park on the
 *  frontend's verdict (Live2D windows); every other session falls through.
 *  Installed once per process, from the host boot path (see startDshHost) so
 *  the listeners predate any turn; `prepend` puts them ahead of the
 *  api-remotes forwarder that claims every scoped dispatch otherwise. */
export function installAnswerers(ctx: Context): void {
  if (answerersInstalled) return;
  answerersInstalled = true;
  // Approval: the frame carries the dsh ApprovalRequest facts, the resume POST
  // verdict maps onto the dsh outcome vocabulary. Rules outrank the window
  // even though LIFO prepending seats this listener ABOVE the rule answerer:
  // the same pure matcher the lucky-permissions answerer runs decides first,
  // so an allow/deny rule settles the request exactly as it would have
  // claimed the waterfall — the window only parks rule-unmatched calls.
  ctx.on(
    'approval/request',
    async (req, next) => {
      const sid = String(req.agent.id);
      if (!chatDriven.has(sid)) return next();
      const session = liveSessions.get(sid);
      if (!session) return next();
      const callId = (req.callId as string | undefined) ?? '';
      const args = (callFromLog(session, callId)?.args as Record<string, unknown>) ?? {};
      const { matchPermissionPattern } = await import('../utils/permissions/index.js');
      const rule = matchPermissionPattern(req.toolName, args);
      if (rule?.behavior === 'deny') return 'rejected';
      if (rule?.behavior === 'allow') return 'allowed-once';
      const verdict = (await holdPark(
        sid,
        'approval',
        { toolName: req.toolName, arguments: args, callId, reason: req.reason },
        req.signal
      )) as { behavior?: string; option?: string };
      if (verdict?.behavior !== 'allow') return 'rejected';
      if (verdict.option === 'accept-session') {
        // dsh has no allowed-session outcome: persist a session-layer allow
        // rule so THIS call passes now and the tool passes for the rest of
        // the session (the lucky rule answerer claims it first next time).
        const { applyPermissionUpdates } = await import('../utils/permissions/index.js');
        applyPermissionUpdates([
          { type: 'addRules', destination: 'session', behavior: 'allow', rules: [{ toolName: req.toolName }] },
        ]);
      }
      return 'allowed-once';
    },
    { prepend: true }
  );
  // Ask: ask_user_question routes through UserQuestionService.ask onto this
  // waterfall; the answer shape is AskUserQuestionAnswer verbatim.
  ctx.on(
    'user-questions/request',
    async (request, next) => {
      const sid = String(request.agent?.id ?? '');
      if (!chatDriven.has(sid)) return next();
      const verdict = (await holdPark(sid, 'ask', { questions: request.questions }, request.signal)) as {
        answers?: unknown;
      };
      // A park only resolves undefined when its signal aborted — throw so
      // ask() maps the outcome to its ASK_ABORTED taxonomy error instead of
      // reporting an empty answer to the model.
      if (!verdict) throw new Error('ask_user_question was aborted before the user answered');
      return { answers: (verdict.answers ?? []) as never };
    },
    { prepend: true }
  );
}

// ── invoke (the wire surface the routes consume) ──

/** Native invoke options — the subset of the legacy surface the routes use. */
export interface InvokeOptions {
  sessionId: string;
  streaming?: boolean;
  unattended?: boolean;
  /** With `unattended`, switch the session via the native permission-preset
   *  write path (e.g. 'danger-full-access') instead of the bare approval
   *  setter — keeps the dsh permission projection on a stock preset. */
  permissionPreset?: string;
  signal?: AbortSignal;
  /** Request passthrough tools (client-executed; e.g. live2d_expression). */
  tools?: unknown[];
  /** Prepended to the prompt (headless helpers have no system channel). */
  system?: string;
  /** Accepted for wire compat — passthrough attachments are not model-visible
   *  on the native path yet. */
  content?: unknown;
  cwd?: string;
  /** Approval/ask verdict for a parked turn (or `continue` to release it). */
  resume?:
    | {
        behavior?: 'allow' | 'deny';
        answers?: { id: string; selected: string[]; custom?: string }[];
      }
    | Record<string, unknown>;
  continue?: boolean;
}

function userMessageOf(text: string): UserMessage {
  return createMessage({
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }) as UserMessage;
}

/** Run one turn natively. Streaming returns the wire-frame generator; else
 *  resolves to the assistant text. `resume`/`continue` deliver a parked
 *  verdict and attach to the still-open turn instead of driving a new one. */
export async function invoke(prompt: string, opts: InvokeOptions): Promise<string | AsyncGenerator<IResponseMessage>> {
  const sid = opts.sessionId;
  if (!isDshHostReady()) throw new Error('dsh host not started');

  if (opts.resume || opts.continue) {
    const verdict = opts.resume ?? { behavior: 'allow' };
    resolvePark(sid, verdict);
    if (!hubFor(sid).open) return opts.streaming ? emptyStream() : '';
    const pump = framePump(sid, opts);
    if (opts.streaming) return pump;
    let out = '';
    for await (const f of pump) {
      if (f.type === 'content') {
        const d = f.data as string | { content?: string };
        out += typeof d === 'string' ? d : (d.content ?? '');
      }
    }
    return out;
  }

  const agent = await ensureDshAgent(sid, {
    cwd: opts.cwd,
    tools: opts.tools,
    unattended: opts.unattended,
    permissionPreset: opts.permissionPreset,
  });
  if (!agent) throw new Error('dsh agent unavailable');

  const text = opts.system ? `${opts.system}\n\n${prompt}` : prompt;
  // Subscribe BEFORE the followup so no early frame is lost; a running agent
  // steers (nearest step boundary) instead of queueing a second turn.
  const pump = framePump(sid, opts);
  const message = userMessageOf(text);
  if (agent.status === 'running' && text.trim()) agent.steer(message);
  else agent.followup(message);

  if (opts.streaming) return pump;
  let out = '';
  for await (const f of pump) {
    if (f.type === 'content') {
      const d = f.data as string | { content?: string };
      out += typeof d === 'string' ? d : (d.content ?? '');
    }
  }
  return out;
}

function emptyStream(): AsyncGenerator<IResponseMessage> {
  return (async function* () {
    /* stale resume — nothing to attach to */
  })();
}

/** Subscribe to the session's derived frames until the turn ends (finish
 *  frame), a park ends the response (permission/ask), or the caller aborts
 *  (the agent's turn is cancelled with it). */
function framePump(sid: string, opts: InvokeOptions): AsyncGenerator<IResponseMessage> {
  const queue: IResponseMessage[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const sub = (f: IResponseMessage): void => {
    queue.push(f);
    wake?.();
    if (f.type === 'finish' || f.type === 'permission' || f.type === 'ask') {
      done = true;
      wake?.();
    }
  };
  const h = hubFor(sid);
  h.subscribers.add(sub);
  const cleanup = (): void => {
    h.subscribers.delete(sub);
  };
  opts.signal?.addEventListener(
    'abort',
    () => {
      cleanup();
      if (!done) {
        getDshContext()
          .then((ctx) => ctx.agents.get(SessionId(sid))?.cancel({ kind: 'user' }))
          .catch(() => {});
      }
      done = true;
      wake?.();
    },
    { once: true }
  );
  return (async function* () {
    try {
      while (true) {
        if (queue.length === 0) {
          if (done) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
          continue;
        }
        yield queue.shift()!;
      }
    } finally {
      cleanup();
    }
  })();
}
