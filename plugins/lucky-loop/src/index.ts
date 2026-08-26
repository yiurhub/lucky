/**
 * Lucky-loop plugin — Lucky's QueryEngine as the default dsh AgentFactory.
 *
 * The dsh agent-loop row is disabled in lucky-bundle — the AgentFactory slot is
 * exclusive (setFactory throws on a second registration). The config knob
 * `dsh.loopDefault` ("lucky" | "dsh") decides who owns the slot at runtime:
 *
 *  - "lucky" (default): this plugin installs LuckyLoopFactory (QueryEngine).
 *  - "dsh": this plugin does NOT claim the slot and instead mounts the
 *    upstream AgentLoop plugin in memory (`ctx.plugin(AgentLoop, …)`),
 *    keeping the returned fiber; flipping back disposes that fiber — which
 *    frees the factory slot through the loop's own setFactory effect — and
 *    re-claims it. Swap = fiber dispose/mount, exactly what composition
 *    would do; there is no delegation layer and no wrapping of ReactLoopAgent.
 *
 * The knob is watched via lucky's config hot-reload; a flip applies only when
 * every live agent on both engines is idle (log + defer otherwise).
 *
 * Plugin contract (per dsh AGENTS.md):
 * - Exports `name` + `inject` + `apply(ctx, config)` + `Config` schema
 * - `apply` installs the factory and registers any startup agents
 * - `Config` is Schemastery schema for deploy-time configuration
 */

import type { Context } from '@deepseek-ai/cordis';
import type {
  Agent,
  AgentFactory,
  AgentHandle,
  AgentOptions,
  CreateAgentOptions,
  ResumeAgentOptions,
  SessionStartSource,
} from '@deepseek-ai/dsh-agent';
import { Inbox } from '@deepseek-ai/dsh-agent';
import { Service } from '@deepseek-ai/cordis';
import { SessionId, type AgentCancelCause, type Session } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';
import { emitAgentEvent } from '@deepseek-ai/dsh-agent';
import { invoke } from 'lucky/dist/agents/coordinator/run.js';
import { abortSuspendedTurn } from 'lucky/dist/agents/query/suspended.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-loop-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-loop';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['agents', 'sessions', 'sessionPersistence'] as const;

import z from '@deepseek-ai/schemastery';

/** Resolved plugin configuration (hand-written — the official Config typing
 *  idiom; schemastery's type face has no z.infer-style helper). */
export interface ResolvedConfig {}

export const Config = z.object({});

/**
 * Which concrete loop owns the exclusive AgentFactory slot. Read from lucky's
 * config knob at apply() time and re-read by the watcher.
 */
type LoopOwner = 'lucky' | 'dsh';

/** Read lucky's `dsh.loopDefault` knob ('lucky' when unset/invalid). */
async function readLoopDefault(): Promise<LoopOwner> {
  try {
    const { loadConfig } = await import('lucky/dist/config/index.js');
    return loadConfig().dsh?.loopDefault === 'dsh' ? 'dsh' : 'lucky';
  } catch {
    return 'lucky';
  }
}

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

  private _status: 'idle' | 'running' = 'idle';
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

  get status(): 'idle' | 'running' {
    return this._status;
  }

  /** Cancel the current turn via lucky's suspended-turn abort mechanism. */
  cancel(cause: AgentCancelCause, _options?: import('@deepseek-ai/dsh-agent').CancelOptions): void {
    void cause;
    const sid = this.id as string;
    abortSuspendedTurn(sid);
    this.abort?.abort();
    this._status = 'idle';
  }

  /** Resolve immediately if idle; otherwise wait for the current turn to finish. */
  whenIdle(): Promise<void> {
    if (this._status === 'idle') return Promise.resolve();
    return new Promise<void>((resolve) => {
      const check = () => {
        if (this._status === 'idle') resolve();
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
  send(message: import('@deepseek-ai/dsh-llm').UserMessage, target: 'next-turn' | 'next-step', wakeup: boolean): void {
    void target;
    void wakeup;
    this.drive(message);
  }

  followup(message: import('@deepseek-ai/dsh-llm').UserMessage): void {
    this.drive(message);
  }

  steer(message: import('@deepseek-ai/dsh-llm').UserMessage): void {
    this.drive(message);
  }

  /** Context injection is handled by lucky's system prompt assembly. */
  inject(message: import('@deepseek-ai/dsh-llm').UserMessage): void {
    void message;
  }

  /** Run one turn through lucky's QueryEngine invoke path. */
  private drive(message: import('@deepseek-ai/dsh-llm').UserMessage): void {
    const sid = this.id as string;
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

    // Queue the followup if a turn is active
    if (this._status === 'running') {
      this.pendingFollowups.push(() => this.drive(message));
      return;
    }

    void (async () => {
      try {
        this._status = 'running';
        this.abort = new AbortController();

        // Invoke lucky's QueryEngine — runMessage's ensureLuckyAgent records
        // the dsh user/message for this turn (a separate dshUserMessage here
        // would double-append it).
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

        // Process queued followups
        while (this.pendingFollowups.length > 0) {
          const next = this.pendingFollowups.shift();
          next?.();
        }
      } catch (e) {
        log.warn({ err: (e as Error)?.message, sid }, 'lucky agent turn failed');
      } finally {
        this.abort = null;
        this._status = 'idle';
      }
    })();
  }
}

/**
 * Lucky-loop service — implements AgentFactory and installs as the default factory.
 *
 * The factory creates LuckyAgents (QueryEngine-backed) for every new session;
 * there is no per-session routing to the native dsh loop (the factory slot is
 * exclusive — see the module docblock).
 */
class LuckyLoopFactory extends Service implements AgentFactory {
  static inject = ['agents', 'sessions', 'sessionPersistence'];

  constructor(
    ctx: Context,
    private readonly config: ResolvedConfig
  ) {
    super(ctx, 'luckyLoop');
    void config;
    // Install as the default agent factory
    ctx.effect(() => ctx.agents.setFactory(this), 'luckyLoop.setFactory()');
  }

  /** Create a new agent via lucky's QueryEngine. */
  async createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> {
    const { sessions, agents } = this.ctx;
    const id = options.sessionId;

    // Prepare session with seed/meta (SessionStore.prepare returns the live Session).
    const session = sessions.prepare(id, {
      ...(options.seed ? { seed: options.seed } : {}),
      ...(options.meta ? { meta: options.meta } : {}),
    });

    // Build agent options from config
    const agentOptions: AgentOptions = {
      provider: options.agentOptions?.provider ?? 'lucky',
      model: options.agentOptions?.model ?? 'lucky-agent',
      maxTokens: options.agentOptions?.maxTokens,
      ...options.agentOptions,
    };

    // Create LuckyAgent instance
    const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

    // Publish: enter the session store, register the agent (public API:
    // enter + announce + agent/created), then notify session-start.
    const detachSession = sessions.enter(session);
    const disposeAgent = agents.register(agent);
    emitAgentEvent(this.ctx, agent, 'agent/session-start', { source: 'startup' as SessionStartSource });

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
    const persistence = this.ctx.get('sessionPersistence');
    if (!persistence) {
      throw new Error('cannot resume: session persistence not configured');
    }

    const id = options.resumeSessionId;
    const preparation = await persistence.prepare(id, options.signal ?? new AbortController().signal);

    try {
      const { sessions, agents } = this.ctx;
      const session = preparation.session;

      const agentOptions: AgentOptions = {
        provider: options.agentOptions?.provider ?? 'lucky',
        model: options.agentOptions?.model ?? 'lucky-agent',
        maxTokens: options.agentOptions?.maxTokens,
        ...options.agentOptions,
      };

      const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

      // Publish: enter the session store, register the agent, notify session-start.
      const detachSession = sessions.enter(session);
      const disposeAgent = agents.register(agent);
      emitAgentEvent(this.ctx, agent, 'agent/session-start', { source: 'resume' as SessionStartSource });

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
 * Runtime loop ownership — the one place that decides who holds the factory
 * slot. Both engines are concrete plugins mounted as in-memory fibers:
 * lucky's factory lives on a dedicated child fiber, the upstream AgentLoop on
 * its own. Swapping = dispose one fiber (its setFactory effect frees the
 * exclusive slot) then mount the other — exactly what composition would do;
 * no delegation layer and no wrapping of ReactLoopAgent.
 */
class LoopSwitch {
  private fiber: import('@deepseek-ai/cordis').Fiber | null = null;
  private switching = false;

  constructor(private readonly ctx: Context) {}

  /** Apply the knob's current value (idempotent). */
  async syncTo(owner: LoopOwner): Promise<void> {
    const wantUpstream = owner === 'dsh';
    const haveUpstream = this.fiber !== null;
    if (wantUpstream === haveUpstream || this.switching) return;

    // Transition safety: only swap while every live agent on either engine is
    // idle — a running turn would be torn down mid-flight by the factory
    // disposal side effects. Log + defer; the next knob flip retries.
    const busy = this.ctx.agents.list().filter((a) => a.status !== 'idle');
    if (busy.length > 0) {
      log.warn({ busy: busy.map((a) => a.id) }, 'loop switch deferred — turns in flight');
      return;
    }

    this.switching = true;
    try {
      // Free the slot first: disposing whichever fiber currently owns it
      // unwinds that engine's setFactory effect.
      const current = this.fiber;
      this.fiber = null;
      await current?.dispose();

      if (wantUpstream) {
        // Mount the upstream AgentLoop plugin; its constructor claims the
        // now-free slot and keeps it until this fiber is disposed again.
        const { AgentLoop } = await import('@deepseek-ai/dsh-agent-loop');
        this.fiber = this.ctx.plugin(AgentLoop, { agents: [] });
        await this.fiber.await();
        log.info('dsh loop owns the AgentFactory slot (upstream AgentLoop mounted)');
      } else {
        // Mount lucky's factory on its own child fiber so the flip-back can
        // free the slot the same way.
        this.fiber = ctxPlugin(this.ctx, () => new LuckyLoopFactory(this.ctx, {}));
        await this.fiber.await();
        log.info('lucky loop owns the AgentFactory slot (QueryEngine factory restored)');
      }
    } catch (e) {
      log.error({ err: (e as Error)?.message }, 'loop switch failed');
      this.fiber = null;
    } finally {
      this.switching = false;
    }
  }

  /** Unmount whichever loop fiber is live (plugin unload path). The slot
   *  frees with it; nothing re-claims until the next boot. */
  async dispose(): Promise<void> {
    const fiber = this.fiber;
    this.fiber = null;
    await fiber?.dispose().catch(() => undefined);
  }
}

/** Mount a callback plugin on a child fiber — the cordis function-plugin
 *  shape; the fiber's dispose unloads whatever the body registered. */
function ctxPlugin(
  ctx: Context,
  body: () => void
): import('@deepseek-ai/cordis').Fiber & PromiseLike<import('@deepseek-ai/cordis').Fiber> {
  type AnyPlugin = Parameters<Context['plugin']>[0];
  return ctx.plugin(body as unknown as AnyPlugin, {});
}

/**
 * Plugin apply function — called by dsh when the bundle loads.
 *
 * Delegates to LoopSwitch for BOTH boot states: the knob decides which
 * concrete loop mounts at startup, and the config watcher swaps ownership on
 * flips without a restart. The subscription is disposed with the plugin fiber.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  void config;
  ctx.effect(() => {
    let disposed = false;
    let offConfig: (() => void) | undefined;
    const sw = new LoopSwitch(ctx);

    void (async () => {
      // Boot: mount whichever engine the knob names. (The patch layer keeps
      // the static agent-loop row disabled because bundle-row mount order is
      // not guaranteed — the switch is the single owner of the slot.)
      await sw.syncTo(await readLoopDefault());
      // Watch the knob for flips without restart. Contained: a watcher
      // failure only means restart-required switching.
      try {
        const luckyCfg = await import('lucky/dist/config/index.js');
        offConfig = luckyCfg.onConfigChange((cfg) => {
          if (disposed) return;
          void sw.syncTo(cfg.dsh?.loopDefault === 'dsh' ? 'dsh' : 'lucky');
        });
      } catch (e) {
        log.warn({ err: (e as Error)?.message }, 'loop-knob watcher unavailable');
      }
    })();

    return () => {
      disposed = true;
      offConfig?.();
      void sw.dispose();
    };
  }, 'lucky-loop-plugin.apply()');
}
