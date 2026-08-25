/** LuckyAgent — lucky's QueryEngine loop as a first-class dsh agent.
 *
 *  Registered per session via ctx.agents.register() (NOT setFactory — the
 *  dsh AgentLoop stays the sole factory; lucky sessions coexist as custom
 *  registered agents, so the web UI can see them in session.list, replay
 *  them via session.history, and drive live ones through followup/steer).
 *  Turns driven over the wire (HTTP SSE / TUI / cron) flow through the same
 *  QueryEngine path, so the event tap in the pipe logs them identically. */
import type { Context } from "@deepseek-ai/cordis";
import type { Agent, AgentCancelCause, AgentOptions, AgentStatus, CancelOptions, Inbox } from "@deepseek-ai/dsh-agent";
import { Inbox as InboxClass } from "@deepseek-ai/dsh-agent";
import { Session, SessionId, type Session as SessionType } from "@deepseek-ai/dsh-session";
import type { UserMessage } from "@deepseek-ai/dsh-llm";
import { getDshContext, isDshHostReady } from "./host.js";
import { dshUserMessage } from "./events.js";
import { invoke } from "../agents/coordinator/run.js";
import { abortSuspendedTurn } from "../agents/query/suspended.js";
import logger from "../utils/logger.js";

const log = logger("dsh-loop");

/** Live dsh twin sessions by lucky session id. */
const sessions = new Map<string, SessionType>();
/** Registered LuckyAgents by lucky session id. */
const agents = new Map<string, LuckyAgent>();
/** Registry disposers by lucky session id — the twin teardown path needs the
 *  exact disposer register() returned (no by-id unregister API exists). */
const disposers = new Map<string, () => void>();

/** The live dsh session twin for a lucky session (null when the host is down/off). */
export function getDshSession(sid: string): SessionType | null {
  return sessions.get(sid) ?? null;
}

/**
 * Ensure a lucky session has its dsh twin: reuse the session/agent the dsh
 * factory already published for this id when present (the plugin-factory
 * path — re-preparing would throw "already exists"), otherwise prepare +
 * enter the session and register a LuckyAgent. When `userText` is present
 * (every runMessage entry) record the user message entering the turn.
 *
 * The twin is also attached to the "Lucky" workspace (created once at the
 * lucky home dir) so the session shows in the dsh web sidebar's workspace
 * grouping instead of Ungrouped. attachSession validates the session header's
 * cwd against the workspace path, so the account only accepts sessions whose
 * effective cwd IS the lucky home — sessions anchored elsewhere stay
 * Ungrouped by design (the registry groups on real directories).
 *
 * Contained: any dsh-side failure logs and leaves lucky's chat path untouched.
 */
export async function ensureLuckyAgent(sid: string, userText?: string, cwd?: string): Promise<void> {
  if (!isDshHostReady()) return;
  try {
    const ctx = await getDshContext();
    let session = sessions.get(sid) ?? ctx.sessions.get(SessionId(sid));
    if (!session) {
      const prepared = ctx.sessions.prepare(SessionId(sid), cwd ? { meta: { cwd } } : undefined);
      const detach = ctx.sessions.enter(prepared);
      void detach;
      session = prepared;
      sessions.set(sid, session);
    }
    if (!agents.has(sid) && !ctx.agents.get(SessionId(sid))) {
      const agent = new LuckyAgent(sid, session, ctx);
      const dispose = ctx.agents.register(agent);
      disposers.set(sid, dispose);
      agents.set(sid, agent);
    }
    await attachTwinWorkspace(ctx, sid, cwd);
    if (userText !== undefined) dshUserMessage(sid, userText);
  } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, "ensure lucky dsh agent failed");
  }
}

/** Lucky workspace id cache — one registry record for the lucky home dir. */
let luckyWorkspaceId: string | null | undefined;

/** Attach a twin session to the "Lucky" workspace (create-on-demand). Every
 *  failure is contained and logged once per call site — grouping is cosmetic
 *  and must never break the chat path. */
async function attachTwinWorkspace(ctx: Context, sid: string, cwd?: string): Promise<void> {
  try {
    const registry = (ctx as { workspaceRegistry?: { create(path: string, title?: string): Promise<{ id: string; attachSession(id: string): Promise<unknown>; sessionIds: readonly string[] }> } }).workspaceRegistry;
    if (!registry || !cwd) return;
    if (luckyWorkspaceId === undefined) {
      const ws = await registry.create(cwd, "Lucky");
      luckyWorkspaceId = ws.id;
    }
    const workspaceId = luckyWorkspaceId as string;
    const ws = (await (registry as unknown as { get(id: string): Promise<unknown> }).get(workspaceId)) as { id: string; attachSession(id: string): Promise<unknown>; sessionIds: readonly string[] } | null;
    if (!ws) { luckyWorkspaceId = undefined; return; }
    if (!ws.sessionIds.includes(SessionId(sid))) await ws.attachSession(SessionId(sid));
  } catch (e) {
    log.debug({ err: (e as Error)?.message, sid }, "workspace attach skipped");
  }
}

/** Tear down every registered twin (host shutdown path). */
export function disposeAllLuckyAgents(): void {
  agents.clear();
  sessions.clear();
}

/** Tear down ONE session's dsh twin (agent + live session entry) — the lucky
 *  side's delete path calls this so a removed lucky session does not linger in
 *  dsh's session.list / agent registry. Contained: an absent twin is a no-op. */
export function disposeDshTwin(sid: string): void {
  const dispose = disposers.get(sid);
  disposers.delete(sid);
  agents.delete(sid);
  sessions.delete(sid);
  try { dispose?.(); } catch (e) {
    log.warn({ err: (e as Error)?.message, sid }, "dispose dsh twin failed");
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
  private _status: AgentStatus = "idle";
  private abort: AbortController | null = null;
  private idleWaiters: Array<() => void> = [];
  private waking = false;

  constructor(sid: string, session: SessionType, ctx: Context) {
    this.id = SessionId(sid);
    this.session = session;
    this.ctx = ctx;
    const agent = this;
    this.inbox = new InboxClass(session, {
      inserted() { /* inbox state only — the UI reads it on demand */ },
      discarded() { /* n/a */ },
      claimed() { /* n/a */ },
    });
    void agent;
  }

  get status(): AgentStatus {
    return this._status;
  }

  cancel(cause: AgentCancelCause, _options?: CancelOptions): void {
    void cause;
    const sid = this.id as string;
    abortSuspendedTurn(sid);
    this.abort?.abort();
  }

  whenIdle(): Promise<void> {
    if (this._status === "idle") return Promise.resolve();
    return new Promise<void>((resolve) => { this.idleWaiters.push(resolve); });
  }

  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // lucky runs its maintenance (compaction, etc.) on its own paths; the
    // registry contract only needs the promise passthrough.
    const controller = new AbortController();
    return task(controller.signal);
  }

  send(message: UserMessage, target: "next-turn" | "next-step", wakeup: boolean): void {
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
   *  pipe's event tap logs the SessionEvents either way. */
  private drive(message: UserMessage): void {
    const sid = this.id as string;
    const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (this.waking) return; // one queued wake is enough; inbox keeps the rest
    this.waking = true;
    void (async () => {
      try {
        if (this._status === "running") {
          // A turn is active: the inflight gate inside the engine serializes
          // callers, so just drive the follow-up after the current settles.
          await this.whenIdle();
        }
        this._status = "running";
        this.abort = new AbortController();
        dshUserMessage(sid, text);
        const stream = await invoke(text, { sessionId: sid, streaming: true, signal: this.abort.signal, unattended: false });
        if (typeof stream !== "string") {
          for await (const _chunk of stream) { void _chunk; }
        }
      } catch (e) {
        log.warn({ err: (e as Error)?.message, sid }, "lucky agent turn failed");
      } finally {
        this.abort = null;
        this._status = "idle";
        this.waking = false;
        const waiters = this.idleWaiters;
        this.idleWaiters = [];
        for (const w of waiters) w();
      }
    })();
  }
}

// The Inbox constructor signature check above keeps the notifications object
// honest; the Session import keeps the branded type live for declarations.
void (null as unknown as Session);
