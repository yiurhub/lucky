/**
 * Lucky-loop plugin — Lucky's QueryEngine as the default dsh AgentFactory.
 *
 * This plugin replaces the dsh agent-loop as the default factory: web UI new
 * sessions create LuckyAgents (powered by QueryEngine) instead of ReactLoopAgent.
 * The dsh agent-loop row is disabled in lucky-bundle; to use dsh loop for specific
 * sessions, users re-enable the agent-loop row via config.
 *
 * Plugin contract (per dsh AGENTS.md):
 * - Exports `name` + `inject` + `apply(ctx, config)` + `Config` schema
 * - `inject` declares dependencies (agents, sessions, sessionPersistence)
 * - `apply` installs the factory and registers any startup agents
 * - `Config` is Schemastery schema for deploy-time configuration
 */

import type { Context } from "@deepseek-ai/cordis";
import type {
  Agent,
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentSetup,
  CreateAgentOptions,
  ResumeAgentOptions,
  SessionStartSource,
} from "@deepseek-ai/dsh-agent";
import { Inbox } from "@deepseek-ai/dsh-agent";
import { Service } from "@deepseek-ai/cordis";
import { SessionId, type AgentCancelCause, type Session } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-session-persistence";
import { emitAgentEvent } from "@deepseek-ai/dsh-agent";
import { invoke } from "../../../src/agents/coordinator/run.js";
import { abortSuspendedTurn } from "../../../src/agents/query/suspended.js";
import logger from "../../../src/utils/logger.js";

const log = logger("lucky-loop-plugin");

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = "@lucky/dsh-loop";

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ["agents", "sessions", "sessionPersistence"] as const;

/**
 * Plugin configuration schema.
 *
 * - `dshLoopSessions`: session id patterns that route to dsh agent-loop instead of lucky.
 *   When enabled, those sessions bypass lucky factory and use dsh loop (requires agent-loop row).
 */
import z from "@deepseek-ai/schemastery";

/** Resolved plugin configuration (hand-written — the official Config typing
 *  idiom; schemastery's type face has no z.infer-style helper). */
export interface ResolvedConfig {
  /** Session id patterns (prefix match) that route to dsh loop instead of lucky. */
  dshLoopSessions: string[];
}

export const Config = z.object({
  /** Session id patterns (prefix match) that route to dsh loop instead of lucky. */
  dshLoopSessions: z.array(z.string().min(1)).default([]),
});

/**
 * LuckyAgent — dsh Agent interface wrapper around lucky's QueryEngine.
 *
 * Implements the Agent contract: status tracking, cancellation, maintenance hooks,
 * and message delivery (send/followup/steer/inject).
 */
class LuckyAgent implements Agent {
  readonly id: SessionId;
  readonly options: AgentOptions;
  readonly session: Session;
  readonly inbox: Inbox;
  readonly ctx: Context;

  private _status: "idle" | "running" = "idle";
  private abort: AbortController | null = null;
  private pendingFollowups: Array<() => void> = [];

  constructor(id: SessionId, options: AgentOptions, session: Session, ctx: Context) {
    this.id = id;
    this.options = options;
    this.session = session;
    // No-op notifications: lucky's QueryEngine owns delivery — the inbox is a
    // contract stub (messages arrive via send/followup/steer below).
    const noopNotifications = { inserted() {}, discarded() {}, claimed() {} };
    this.inbox = new Inbox(session, noopNotifications);
    this.ctx = ctx;
  }

  get status(): "idle" | "running" {
    return this._status;
  }

  /** Cancel the current turn via lucky's suspended-turn abort mechanism. */
  cancel(cause: AgentCancelCause, _options?: import("@deepseek-ai/dsh-agent").CancelOptions): void {
    void cause;
    const sid = this.id as string;
    abortSuspendedTurn(sid);
    this.abort?.abort();
    this._status = "idle";
  }

  /** Resolve immediately if idle; otherwise wait for the current turn to finish. */
  whenIdle(): Promise<void> {
    if (this._status === "idle") return Promise.resolve();
    return new Promise<void>((resolve) => {
      const check = () => {
        if (this._status === "idle") resolve();
      };
      const interval = setInterval(check, 50);
      // Clean up after 5 seconds (safety net)
      setTimeout(() => {
        clearInterval(interval);
        resolve();
      }, 5000);
    });
  }

  /** Run maintenance tasks (compaction, etc.) through lucky's existing paths. */
  async runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // lucky runs maintenance on its own schedule; this is a passthrough for the contract.
    const controller = new AbortController();
    return task(controller.signal);
  }

  /** Deliver a user message to the QueryEngine. */
  send(message: import("@deepseek-ai/dsh-llm").UserMessage, target: "next-turn" | "next-step", wakeup: boolean): void {
    void target;
    void wakeup;
    this.drive(message);
  }

  followup(message: import("@deepseek-ai/dsh-llm").UserMessage): void {
    this.drive(message);
  }

  steer(message: import("@deepseek-ai/dsh-llm").UserMessage): void {
    this.drive(message);
  }

  /** Context injection is handled by lucky's system prompt assembly. */
  inject(message: import("@deepseek-ai/dsh-llm").UserMessage): void {
    void message;
  }

  /** Run one turn through lucky's QueryEngine invoke path. */
  private drive(message: import("@deepseek-ai/dsh-llm").UserMessage): void {
    const sid = this.id as string;
    const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");

    // Queue the followup if a turn is active
    if (this._status === "running") {
      this.pendingFollowups.push(() => this.drive(message));
      return;
    }

    void (async () => {
      try {
        this._status = "running";
        this.abort = new AbortController();

        // Import and use dsh's user message recording
        const { dshUserMessage } = await import("../../../src/dsh/events.js");
        dshUserMessage(sid, text);

        // Invoke lucky's QueryEngine
        const stream = await invoke(text, {
          sessionId: sid,
          streaming: true,
          signal: this.abort.signal,
          unattended: false,
        });

        if (typeof stream !== "string") {
          for await (const _chunk of stream) {
            void _chunk;
          }
        }

        // Process queued followups
        while (this.pendingFollowups.length > 0) {
          const next = this.pendingFollowups.shift();
          next?.();
        }
      } catch (e) {
        log.warn({ err: (e as Error)?.message, sid }, "lucky agent turn failed");
      } finally {
        this.abort = null;
        this._status = "idle";
      }
    })();
  }
}

/**
 * Lucky-loop service — implements AgentFactory and installs as the default factory.
 *
 * The factory creates LuckyAgents (QueryEngine-backed) for all new sessions unless
 * the session id matches a `dshLoopSessions` pattern (routes to dsh loop instead).
 */
class LuckyLoopFactory extends Service implements AgentFactory {
  static inject = ["agents", "sessions", "sessionPersistence"];

  constructor(
    ctx: Context,
    private readonly config: ResolvedConfig,
  ) {
    super(ctx, "luckyLoop");
    // Install as the default agent factory
    ctx.effect(() => ctx.agents.setFactory(this), "luckyLoop.setFactory()");
  }

  /** Check if a session should route to dsh loop instead of lucky. */
  private shouldRouteToDshLoop(sessionId: SessionId): boolean {
    const sid = sessionId as string;
    return this.config.dshLoopSessions.some((pattern) => sid.startsWith(pattern));
  }

  /**
   * Create a new agent via lucky's QueryEngine.
   *
   * If the session id matches a dshLoopSessions pattern, this throws (caller should
   * use dsh factory directly for those sessions).
   */
  async createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> {
    if (this.shouldRouteToDshLoop(options.sessionId)) {
      throw new Error(
        `Session "${options.sessionId}" matches dshLoopSessions pattern; ` +
          `use dsh agent-loop factory for this session`,
      );
    }

    const { sessions, agents } = this.ctx;
    const id = options.sessionId;

    // Prepare session with seed/meta (SessionStore.prepare returns the live Session).
    const session = sessions.prepare(id, {
      ...(options.seed ? { seed: options.seed } : {}),
      ...(options.meta ? { meta: options.meta } : {}),
    });

    // Build agent options from config
    const agentOptions: AgentOptions = {
      provider: options.agentOptions?.provider ?? "lucky",
      model: options.agentOptions?.model ?? "lucky-agent",
      maxTokens: options.agentOptions?.maxTokens,
      ...options.agentOptions,
    };

    // Create LuckyAgent instance
    const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

    // Publish: enter the session store, register the agent (public API:
    // enter + announce + agent/created), then notify session-start.
    const detachSession = sessions.enter(session);
    const disposeAgent = agents.register(agent);
    emitAgentEvent(this.ctx, agent, "agent/session-start", { source: "startup" as SessionStartSource });

    // Return handle
    const dispose = async (): Promise<void> => {
      disposeAgent();
      detachSession();
    };

    return { agent, dispose };
  }

  /**
   * Resume an agent from persistence.
   *
   * Lucky sessions are persisted in ~/.lucky/sessions/<id>/; this hook ensures
   * resumed lucky sessions continue using QueryEngine.
   */
  async resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle> {
    if (this.shouldRouteToDshLoop(options.resumeSessionId)) {
      throw new Error(
        `Session "${options.resumeSessionId}" matches dshLoopSessions pattern; ` +
          `use dsh agent-loop factory for this session`,
      );
    }

    const persistence = this.ctx.get("sessionPersistence");
    if (!persistence) {
      throw new Error("cannot resume: session persistence not configured");
    }

    const id = options.resumeSessionId;
    const preparation = await persistence.prepare(id, options.signal ?? new AbortController().signal);

    try {
      const { sessions, agents } = this.ctx;
      const session = preparation.session;

      const agentOptions: AgentOptions = {
        provider: options.agentOptions?.provider ?? "lucky",
        model: options.agentOptions?.model ?? "lucky-agent",
        maxTokens: options.agentOptions?.maxTokens,
        ...options.agentOptions,
      };

      const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

      // Publish: enter the session store, register the agent, notify session-start.
      const detachSession = sessions.enter(session);
      const disposeAgent = agents.register(agent);
      emitAgentEvent(this.ctx, agent, "agent/session-start", { source: "resume" as SessionStartSource });

      const dispose = async (): Promise<void> => {
        disposeAgent();
        detachSession();
      };

      return { agent, dispose };
    } finally {
      preparation[Symbol.dispose]();
    }
  }
}

/**
 * Plugin apply function — called by dsh when the bundle loads.
 *
 * Creates and installs the LuckyLoopFactory service.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckyLoopFactory(ctx, config);
    return () => { /* Service disposal unwinds the factory effect */ };
  }, "lucky-loop-plugin.apply()");
}
