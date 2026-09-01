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
import { createScope } from '@deepseek-ai/dsh-scope';
import { SessionId, type AgentCancelCause, type Session } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';
import { emitAgentEvent } from '@deepseek-ai/dsh-agent';
import { invoke } from 'lucky/dist/agents/coordinator/run.js';
import { abortSuspendedTurn } from 'lucky/dist/agents/query/suspended.js';
import { loadConfig } from 'lucky/dist/config/index.js';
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
    return loadConfig().dsh?.loopDefault === 'dsh' ? 'dsh' : 'lucky';
  } catch {
    return 'lucky';
  }
}

/** Default agent options: the caller's selection (the api-proxy passes the
 *  dsh-persisted default) or lucky's `defaults.model.primary`
 *  ("provider/modelId") — never an invented id no route serves. */
function resolveAgentOptions(overrides?: AgentOptions): AgentOptions {
  let provider: string | undefined;
  let model: string | undefined;
  try {
    const [p, m] = (loadConfig().defaults?.model?.primary ?? '').split('/');
    if (p && m) {
      provider = p;
      model = m;
    }
  } catch {
    /* config unreadable — the caller's values stand on their own */
  }
  const { provider: op, model: om, ...rest } = overrides ?? {};
  return { provider: op ?? provider, model: om ?? model, ...rest };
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
  private readonly scope: ReturnType<typeof createScope>;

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
    // Scoped context with the `agent` own property (ReactLoopAgent parity):
    // the api-proxy's preset setup reads `agentCtx.agent` to install the
    // model selection, and the selection's event listeners must land on this
    // agent's scope — not the factory root, where they would leak host-wide.
    this.scope = createScope(ctx, this);
    this.ctx = this.scope.ctx.extend({ agent: this });
  }

  /** Release the scope fiber — the handle-dispose tail. */
  dispose(): void {
    void this.scope.dispose();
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
    const agentOptions: AgentOptions = resolveAgentOptions(options.agentOptions);

    // Create LuckyAgent instance
    const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

    // Agent-preset setup (the api-proxy passes the composed preset's setup):
    // run it against the agent scope before publication — upstream's contract.
    // Nothing is entered yet, so a throw leaves no half-published session.
    const setupCommit = await options.setup?.(agent.ctx);
    setupCommit?.commit();

    // Publish: enter + announce the session (announce fires session/created,
    // which registers it with the persistence backend so header/cwd
    // materialize before turn 1 — upstream publish parity), register the
    // agent (enter + announce + agent/created), then notify session-start.
    const detachSession = sessions.enter(session);
    try {
      sessions.announce(session);
    } catch (e) {
      log.warn({ err: (e as Error)?.message, id }, 'announce dsh session failed');
    }
    const disposeAgent = agents.register(agent);
    emitAgentEvent(this.ctx, agent, 'agent/session-start', { source: 'startup' as SessionStartSource });

    // Return handle
    const dispose = async (): Promise<void> => {
      disposeAgent();
      detachSession();
      agent.dispose();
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

      const agentOptions: AgentOptions = resolveAgentOptions(options.agentOptions);

      const agent = new LuckyAgent(id, agentOptions, session, this.ctx);

      // Publish: enter the session store, register the agent, notify session-start.
      const detachSession = sessions.enter(session);
      const disposeAgent = agents.register(agent);
      emitAgentEvent(this.ctx, agent, 'agent/session-start', { source: 'resume' as SessionStartSource });

      const dispose = async (): Promise<void> => {
        disposeAgent();
        detachSession();
        agent.dispose();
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
  /** Which engine currently owns the slot — 'none' until a mount succeeds.
   *  Tracking the OWNER (not "is a fiber live") is load-bearing: a fiber-less
   *  state means nothing is mounted, not that lucky's factory is serving, so
   *  guarding on fiber presence alone skips the boot mount entirely and leaves
   *  the exclusive slot empty — every dsh-native new session then fails with
   *  "no agent factory registered". */
  private owner: 'none' | LoopOwner = 'none';
  private switching = false;
  /** A flip that met busy agents and is waiting for them to go idle. */
  private pending: LoopOwner | null = null;
  private retryTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly ctx: Context) {}

  /** Apply the knob's current value (idempotent). */
  async syncTo(owner: LoopOwner): Promise<void> {
    if (this.owner === owner || this.switching) {
      // A sync that matches the mounted owner makes any older deferred flip
      // stale — drop it so the retry poll stops chasing it.
      if (this.owner === owner) this.pending = null;
      return;
    }

    // Transition safety: only swap while every live agent on either engine is
    // idle — a running turn would be torn down mid-flight by the factory
    // disposal side effects. Park the flip; the retry poll below applies it
    // the moment the last agent goes idle (a bare defer would never fire
    // again — the knob is already written, so no second change event comes).
    const busy = this.ctx.agents.list().filter((a) => a.status !== 'idle');
    if (busy.length > 0) {
      log.warn(
        { busy: busy.map((a) => a.id), target: owner },
        'loop switch deferred — turns in flight; will apply when agents go idle'
      );
      this.pending = owner;
      this.scheduleRetry();
      return;
    }

    this.switching = true;
    try {
      // Free the slot first: disposing whichever fiber currently owns it
      // unwinds that engine's setFactory effect.
      const current = this.fiber;
      this.fiber = null;
      await current?.dispose();

      if (owner === 'dsh') {
        // Mount the upstream AgentLoop plugin; its constructor claims the
        // now-free slot and keeps it until this fiber is disposed again.
        const { AgentLoop } = await import('@deepseek-ai/dsh-agent-loop');
        this.fiber = this.ctx.plugin(AgentLoop, { agents: [] });
        await this.fiber.await();
        this.owner = 'dsh';
        log.info('dsh loop owns the AgentFactory slot (upstream AgentLoop mounted)');
      } else {
        // Mount lucky's factory as a CLASS plugin: cordis constructs it on
        // the fiber's own ctx (service + setFactory effect ride that fiber,
        // so this dispose frees both). A function body would run as an effect
        // callback — constructing-and-returning the Service there throws
        // "Invalid effect" and half-claims the slot.
        this.fiber = this.ctx.plugin(LuckyLoopFactory, {});
        await this.fiber.await();
        this.owner = 'lucky';
        log.info('lucky loop owns the AgentFactory slot (QueryEngine factory restored)');
      }
    } catch (e) {
      log.error({ err: (e as Error)?.message }, 'loop switch failed');
      // A failed mount may leave the service/effect half-registered — unwind
      // the fiber so the slot and the 'luckyLoop' service name come free.
      const failed = this.fiber;
      this.fiber = null;
      this.owner = 'none';
      try {
        await failed?.dispose?.();
      } catch {
        /* teardown best-effort */
      }
    } finally {
      this.switching = false;
    }
  }

  /** Poll a deferred flip: once every live agent is idle, run the parked
   *  syncTo (which re-defers onto a fresh poll if agents started again). */
  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    this.retryTimer = setInterval(() => {
      const target = this.pending;
      if (target === null || this.owner === target) {
        this.pending = null;
        this.cancelRetry();
        return;
      }
      const busy = this.ctx.agents.list().filter((a) => a.status !== 'idle');
      if (busy.length > 0) return;
      this.cancelRetry();
      this.pending = null;
      void this.syncTo(target).catch(() => undefined);
    }, 2000);
    this.retryTimer.unref?.();
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Unmount whichever loop fiber is live (plugin unload path). The slot
   *  frees with it; nothing re-claims until the next boot. */
  async dispose(): Promise<void> {
    this.cancelRetry();
    this.pending = null;
    const fiber = this.fiber;
    this.fiber = null;
    this.owner = 'none';
    try {
      // cordis Fiber.dispose returns void (it is the effect disposer call) —
      // no promise to chain, so guard rather than .catch the result.
      await fiber?.dispose?.();
    } catch {
      /* teardown best-effort */
    }
  }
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
