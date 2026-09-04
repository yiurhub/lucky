/** LuckyAgent — lucky's QueryEngine loop as a first-class dsh agent.
 *
 *  Registered per session via ctx.agents.register() (NOT setFactory — the
 *  dsh AgentLoop stays the sole factory; lucky sessions coexist as custom
 *  registered agents, so the web UI can see them in session.list, replay
 *  them via session.history, and drive live ones through followup/steer).
 *  Turns driven over the wire (HTTP SSE / TUI / cron) flow through the same
 *  QueryEngine path, so the event tap in the pipe logs them identically. */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentCancelCause, AgentOptions, AgentStatus, CancelOptions, Inbox } from '@deepseek-ai/dsh-agent';
import { Inbox as InboxClass } from '@deepseek-ai/dsh-agent';
import { createScope } from '@deepseek-ai/dsh-scope';
import { Session, SessionId, SessionPreparation, type Session as SessionType } from '@deepseek-ai/dsh-session';
// The ambient `ctx.sessionPersistence` typing rides this module's cordis merge.
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { getSession } from '../services/session/config.js';
import logger from '../utils/logger.js';
import { getDshContext, isDshHostReady } from './host.js';
import { legacySeedEvents } from './read.js';
import { disposeDshProjection, dshUserMessage  } from './events.js';
import { invoke } from '@/agents/index.js';
import { abortSuspendedTurn } from '@/agents/query/index.js';

const log = logger('dsh-loop');

/** Live dsh twin sessions by lucky session id. */
const sessions = new Map<string, SessionType>();
/** Registered LuckyAgents by lucky session id. */
const agents = new Map<string, LuckyAgent>();
/** Registry disposers by lucky session id — the twin teardown path needs the
 *  exact disposer register() returned (no by-id unregister API exists). */
const disposers = new Map<string, () => void>();
/** Sessions whose turns are driven through lucky's engine (every
 *  ensureLuckyAgent entry). The interaction router reads this to attribute a
 *  park: members are lucky-originated (OS popup allowed per the knob),
 *  everything else is a dsh-native session (inline-only, no OS popup). */
const luckyOwned = new Set<string>();

/** Whether `sid` is a lucky-originated session (driven through lucky's
 *  engine). dsh-native sessions — created by the web UI on the upstream
 *  loop — return false. */
export function isLuckyOwnedSession(sid: string): boolean {
  return luckyOwned.has(sid);
}

/** The live dsh session twin for a lucky session (null when the host is down/off). */
export function getDshSession(sid: string): SessionType | null {
  return sessions.get(sid) ?? null;
}

/**
 * Fire-and-forget durability checkpoint for one session's dsh twin — the
 * upstream checkpoint-policy barrier (`ctx.sessions.flush(session)`) wired at
 * lucky's own boundaries, which the policy's AgentLoop listeners never see
 * (lucky drives the QueryEngine, not the upstream loop). Contained: failure
 * logs and never throws into the chat path.
 */
export function flushDshTwin(sid: string): void {
  if (!isDshHostReady()) return;
  void (async () => {
    try {
      const ctx = await getDshContext();
      const session = sessions.get(sid);
      if (!session) return;
      await ctx.sessions.flush(session);
    } catch (e) {
      log.warn({ err: (e as Error)?.message, sid }, 'dsh twin flush failed');
    }
  })();
}

/**
 * Ensure a lucky session has its dsh twin: reuse the session/agent the dsh
 * factory already published for this id when present (the plugin-factory
 * path — re-preparing would throw "already exists"), otherwise prepare +
 * enter the session and register a LuckyAgent. Either way the live session
 * is mirrored into the local map — the projection calls in events.ts gate
 * on {@link getDshSession}, so a factory-published twin must be visible
 * there too or every append silently no-ops. When `userText` is present
 * (every runMessage entry) record the user message entering the turn.
 *
 * The twin carries the lucky session's REAL cwd (explicit param, else the
 * persisted session.json cwd) as meta.cwd, so dsh's workspaceRegistry groups
 * it by real directory natively. A persisted title is projected via dsh's
 * native log-only `session/title` event (user-rename shape) for the sidebar.
 *
 * Contained: any dsh-side failure logs and leaves lucky's chat path untouched.
 */
export async function ensureLuckyAgent(sid: string, userText?: string, cwd?: string): Promise<void> {
  // Attribution first: this call site is every lucky-engine turn entry, so
  // the session is lucky-originated even when the twin itself can't be
  // created (host down) — the interaction router must still route its parks.
  luckyOwned.add(sid);
  if (!isDshHostReady()) return;
  try {
    const ctx = await getDshContext();
    // Real-cwd parity: explicit param wins, else the session.json cwd — the
    // same anchor invoke() forces onto tools and system prompt.
    const stored = await getSession(sid);
    const effectiveCwd = cwd ?? stored?.config.cwd;
    let session = sessions.get(sid) ?? ctx.sessions.get(SessionId(sid));
    if (!session) {
      // Restart resume parity (upstream factory.resume shape) FIRST: a session
      // whose log the persistence backend already holds must come back as the
      // RESTORED log. A bare prepare over an existing artifact would publish
      // an unadopted twin whose empty surface shadows the stored log and
      // whose id then blocks persistence.prepare. Throws "not found" for a
      // genuinely new session — that case falls through to the legacy-seed
      // branch below. No announce on this path: the session was created once,
      // the first append claims ownership (onCreated case 1), mirroring the
      // factory's resume which enters without announcing.
      const persistence = ctx.sessionPersistence as
        { prepare(id: SessionId, signal?: AbortSignal): Promise<SessionPreparation> } | undefined;
      if (persistence) {
        try {
          const preparation = await persistence.prepare(SessionId(sid));
          const resumed = preparation.session;
          const detach = ctx.sessions.enter(resumed);
          void detach;
          preparation[Symbol.dispose]();
          session = resumed;
        } catch (e) {
          log.debug({ err: (e as Error)?.message, sid }, 'dsh resume not applicable — falling back to a fresh twin');
        }
      }
    }
    if (!session) {
      // Legacy transition: a lucky session whose history predates the dsh
      // store (checkpoint-only — chatted while the host was down, or created
      // before the store became the transcript source) replays that history
      // into the fresh twin as a constructor seed, upstream's own replay
      // mechanism (the Session constructor projects session/end-seed itself).
      // Only sessions with NO stored log reach this branch — a stored log is
      // adopted by the resume path above — so the seed can never duplicate
      // history.
      const seed = await legacySeedEvents(sid);
      const prepared = ctx.sessions.prepare(
        SessionId(sid),
        seed.length > 0
          ? {
              seed,
              meta: { ...(effectiveCwd ? { cwd: effectiveCwd } : {}), seedLength: seed.length },
            }
          : effectiveCwd
            ? { meta: { cwd: effectiveCwd } }
            : undefined
      );
      const detach = ctx.sessions.enter(prepared);
      void detach;
      // Upstream sessions.create() transaction tail: announce fires
      // `session/created`, which registers the twin with the persistence
      // backend so its header/cwd materialize immediately (before turn 1)
      // and every later flush finds owned state instead of an adopt that
      // can collide. Contained: an unannounced twin still turns fine, its
      // log just registers lazily on first append.
      try {
        ctx.sessions.announce(prepared);
        flushDshTwin(sid);
      } catch (e) {
        log.warn({ err: (e as Error)?.message, sid }, 'announce dsh twin failed');
      }
      session = prepared;
    }
    sessions.set(sid, session);
    if (!agents.has(sid) && !ctx.agents.get(SessionId(sid))) {
      const agent = new LuckyAgent(sid, session, ctx);
      const dispose = ctx.agents.register(agent);
      disposers.set(sid, dispose);
      agents.set(sid, agent);
    }
    if (userText !== undefined) dshUserMessage(sid, userText);
    projectTwinTitle(session, stored?.config.title);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, stack: (e as Error)?.stack, sid }, 'ensure lucky dsh agent failed');
  }
}

/**
 * Project the lucky session's persisted title onto the twin via dsh's native
 * log-only `session/title` event (user-rename shape: empty messageSeqs pin the
 * title; the type is not surface-eligible, so no surfaceOp). Skipped when the
 * folded title already matches. Contained: a failure logs and moves on.
 */
function projectTwinTitle(session: SessionType, title?: string): void {
  try {
    if (!title) return;
    // session/title is a plugin-merged SessionEventMap member — outside this
    // compilation's core vocabulary, so the fold reads through a loose cast.
    const titles = session.events.filter((e) => (e as { type: string }).type === 'session/title');
    const current = titles[titles.length - 1] as { data?: { title?: string } } | undefined;
    if (current?.data?.title === title) return;
    (session as unknown as { append(type: string, data: unknown): unknown }).append('session/title', {
      title,
      messageSeqs: [],
      source: { kind: 'user' },
    });
  } catch (e) {
    log.debug({ err: (e as Error)?.message }, 'twin title projection skipped');
  }
}

/** Flip the registered twin's running phase for an engine-driven turn —
 *  the events projection calls this at turn boundaries so the live2d entry's
 *  turns surface in dsh's agent registry exactly like drive()'s do. */
export function markTwinRunning(sid: string, running: boolean): void {
  agents.get(sid)?.markRunning(running);
}

/** Tear down every registered twin (host shutdown path). */
export function disposeAllLuckyAgents(): void {
  for (const sid of sessions.keys()) {
    try {
      disposeDshProjection(sid);
    } catch {
      /* teardown best-effort */
    }
  }
  for (const agent of agents.values()) {
    try {
      agent.dispose();
    } catch {
      /* teardown best-effort */
    }
  }
  agents.clear();
  sessions.clear();
  luckyOwned.clear();
}

/** Tear down ONE session's dsh twin (agent + live session entry) — the lucky
 *  side's delete path calls this so a removed lucky session does not linger in
 *  dsh's session.list / agent registry. Contained: an absent twin is a no-op. */
export function disposeDshTwin(sid: string): void {
  const dispose = disposers.get(sid);
  const twin = agents.get(sid);
  disposers.delete(sid);
  agents.delete(sid);
  sessions.delete(sid);
  luckyOwned.delete(sid);
  try {
    disposeDshProjection(sid);
  } catch {
    /* projection state teardown best-effort */
  }
  try {
    dispose?.();
    twin?.dispose();
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, 'dispose dsh twin failed');
  }
}

type CancelCause = string;

/** lucky's loop wrapped in the dsh Agent interface. */
class LuckyAgent implements Agent {
  readonly id: SessionId;
  readonly options: AgentOptions = {};
  readonly session: SessionType;
  readonly ctx: Context;
  readonly inbox: Inbox;
  private readonly scope: ReturnType<typeof createScope>;
  private _status: AgentStatus = 'idle';
  private abort: AbortController | null = null;
  private idleWaiters: Array<() => void> = [];
  private waking = false;

  constructor(sid: string, session: SessionType, ctx: Context) {
    this.id = SessionId(sid);
    this.session = session;
    // Scoped context with the `agent` own property (ReactLoopAgent parity):
    // model-selection listeners installed on the twin's ctx must land on its
    // own scope, not the host root, where they would leak host-wide.
    this.scope = createScope(ctx, this);
    this.ctx = this.scope.ctx.extend({ agent: this });
    // The isolated scope doesn't inherit the host's tools registry; agent-
    // scoped plugins (dsh-schedule's registerScheduleTools) read
    // agent.ctx.tools, so provide the root registry explicitly
    // (ReactLoopAgent parity).
    this.ctx.provide('tools', ctx.get('tools'));
    this.inbox = new InboxClass(session, {
      inserted() {
        /* inbox state only — the UI reads it on demand */
      },
      discarded() {
        /* n/a */
      },
      claimed() {
        /* n/a */
      },
    });
  }

  /** Release the scope fiber — the twin-teardown tail. */
  dispose(): void {
    void this.scope.dispose();
  }

  get status(): AgentStatus {
    return this._status;
  }

  /** Mirror an engine-driven turn's phase onto the registry agent. The
   *  live2d entry (QueryEngine via /api/v1/chat) never routes through
   *  drive(), so its turns must still flip the public status and emit
   *  `agent/status` — what session.list reads for `running` (the "Deep
   *  diving..." turn status) and the api-proxy streams as
   *  host/session-status frames. */
  markRunning(running: boolean): void {
    const next: AgentStatus = running ? 'running' : 'idle';
    if (this._status === next) return;
    this._status = next;
    this.ctx.emit('agent/status', { agent: this, status: next });
    if (!running) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  cancel(cause: AgentCancelCause, _options?: CancelOptions): void {
    void cause;
    const sid = this.id as string;
    abortSuspendedTurn(sid);
    this.abort?.abort();
  }

  whenIdle(): Promise<void> {
    if (this._status === 'idle') return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // lucky runs its maintenance (compaction, etc.) on its own paths; the
    // registry contract only needs the promise passthrough.
    const controller = new AbortController();
    return task(controller.signal);
  }

  send(message: UserMessage, target: 'next-turn' | 'next-step', wakeup: boolean): void {
    void target;
    void wakeup;
    this.drive(message);
  }

  followup(message: UserMessage): void {
    this.drive(message);
  }

  steer(message: UserMessage): void {
    this.drive(message);
  }

  inject(message: UserMessage): void {
    void message;
    // Context injection rides lucky's own system-prompt assembly; recorded as
    // a no-op here so third-party callers get contract behavior, not a crash.
  }

  /** Run one turn through the same invoke() path the HTTP route uses — the
   *  pipe's event tap logs the SessionEvents either way. runMessage's
   *  ensureLuckyAgent records the dsh user/message for this turn (a separate
   *  dshUserMessage here would double-append it). */
  private drive(message: UserMessage): void {
    const sid = this.id as string;
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    if (this.waking) return; // one queued wake is enough; inbox keeps the rest
    this.waking = true;
    void (async () => {
      try {
        if (this._status === 'running') {
          // A turn is active: the inflight gate inside the engine serializes
          // callers, so just drive the follow-up after the current settles.
          await this.whenIdle();
        }
        this._status = 'running';
        this.ctx.emit('agent/status', { agent: this, status: 'running' });
        this.abort = new AbortController();
        const stream = await invoke(text, {
          sessionId: sid,
          streaming: true,
          signal: this.abort.signal,
          unattended: false,
        });
        if (typeof stream !== 'string') {
          for await (const _chunk of stream) {
            void _chunk;
          }
        }
      } catch (e) {
        log.warn({ err: (e as Error)?.message, sid }, 'lucky agent turn failed');
      } finally {
        this.abort = null;
        this.markRunning(false);
        this.waking = false;
      }
    })();
  }
}

// The Inbox constructor signature check above keeps the notifications object
// honest; the Session import keeps the branded type live for declarations.
void (null as unknown as Session);
