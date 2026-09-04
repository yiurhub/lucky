/**
 * Lucky-loop plugin — lucky's loop flavor as an extension layer over the
 * official dsh AgentLoop (decision D5=B: the QueryEngine is no longer a loop).
 *
 * Both knob states mount an in-memory AgentLoop fiber as the exclusive
 * AgentFactory; the config knob `dsh.loopDefault` ("lucky" | "dsh") decides
 * which concrete factory class owns the slot:
 *
 *  - "lucky" (default): {@link LuckyAgentLoop} — the upstream AgentLoop with
 *    one extension: a model route defaulted from lucky's
 *    `defaults.model.primary` whenever the caller named none.
 *  - "dsh": the vanilla upstream AgentLoop.
 *
 * The defaulting happens at create/resume time on AgentOptions — NOT on the
 * agent/request waterfall — because prompt assembly runs BEFORE the request:
 * the loop renders `{{provider}}`/`{{model}}` prompt variables from
 * `agent.options` in pre-step, so an option-less agent dies with a prompt
 * variable error before any model call could be configured (this is the exact
 * behavior the QueryEngine-era factory provided via resolveAgentOptions).
 *
 * Everything else lucky's loop used to own is native by construction:
 * turn/step session events are appended by ReactLoopAgent itself (isomorphic
 * by definition), `agent/status` drives the registry running flag the web UI
 * derives "Deep diving" from, compaction is dsh's own (compaction-basic +
 * /compact), approvals/asks flow through ctx.approval / ctx.userQuestions to
 * whichever answerers are mounted, and per-session model provenance logs as
 * request/header + request/context. Lucky sessions still driven over the
 * legacy wire (the SSE chat route, cron/task funnels) keep their existing
 * twin machinery in src/dsh/loop.ts until those funnels re-point at the
 * registry — this plugin does not duplicate it.
 *
 * The knob is watched via lucky's config hot-reload; a flip applies only when
 * every live agent on the current engine is idle (log + defer otherwise).
 * Swapping disposes the whole in-memory fiber — its setFactory effect frees
 * the exclusive slot — then mounts the new factory; there is no delegation
 * layer and no wrapping of ReactLoopAgent.
 *
 * Plugin contract (per dsh AGENTS.md):
 * - Exports `name` + `inject` + `apply(ctx, config)` + `Config` schema
 * - `apply` installs the factory and registers any startup agents
 * - `Config` is Schemastery schema for deploy-time configuration
 */

import type { Context } from '@deepseek-ai/cordis';
import type { AgentHandle, AgentOptions, CreateAgentOptions, ResumeAgentOptions } from '@deepseek-ai/dsh-agent';
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop';
import z from '@deepseek-ai/schemastery';
import { loadConfig } from 'lucky/dist/config/index.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-loop-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-loop';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['agents', 'sessions', 'sessionPersistence', 'llm', 'tools', 'systemPrompt'] as const;

/** Resolved plugin configuration (hand-written — the official Config typing
 *  idiom; schemastery's type face has no z.infer-style helper). */
export interface ResolvedConfig {}

export const Config = z.object({});

/** Which concrete factory owns the exclusive AgentFactory slot. */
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
 *  ("provider/model") — never an invented id no route serves. */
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
 * Lucky's AgentLoop: the upstream factory, unchanged except that create and
 * resume default the model route from lucky's config when the caller named
 * none (the QueryEngine-era factory's resolveAgentOptions, kept as a subclass
 * rather than a wrapper so the exclusive-slot mechanics, lifecycle safety, and
 * settings registration stay the upstream implementation's).
 */
class LuckyAgentLoop extends AgentLoop {
  override async createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle> {
    return super.createAgent(ownerCtx, { ...options, agentOptions: resolveAgentOptions(options.agentOptions) });
  }

  override async resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle> {
    return super.resume(ownerCtx, { ...options, agentOptions: resolveAgentOptions(options.agentOptions) });
  }
}

/**
 * Runtime loop ownership — the one place that decides which factory class
 * owns the exclusive AgentFactory slot. Both concrete factories are mounted
 * as in-memory fibers (the static bundle row stays disabled — see
 * cordis.patch.yml — because bundle-row mount order is not guaranteed; this
 * switch is the sole owner of the slot). Swapping = dispose the current fiber
 * (its setFactory effect frees the slot), then mount the other — exactly what
 * composition would do; no delegation layer and no wrapping of ReactLoopAgent.
 */
class LoopSwitch {
  private fiber: import('@deepseek-ai/cordis').Fiber | null = null;
  /** Which factory currently owns the slot — 'none' until a mount succeeds.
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
        // Mount the vanilla upstream AgentLoop plugin; its constructor claims
        // the now-free slot and keeps it until this fiber is disposed again.
        this.fiber = this.ctx.plugin(AgentLoop, { agents: [] });
        await this.fiber.await();
        log.info('dsh loop owns the AgentFactory slot (vanilla AgentLoop mounted)');
      } else {
        // Mount lucky's factory as a CLASS plugin: cordis constructs it on
        // the fiber's own ctx (service + setFactory effect ride that fiber,
        // so this dispose frees both). A function body would run as an effect
        // callback — constructing-and-returning the Service there throws
        // "Invalid effect" and half-claims the slot.
        this.fiber = this.ctx.plugin(LuckyAgentLoop, { agents: [] });
        await this.fiber.await();
        log.info('lucky loop owns the AgentFactory slot (AgentLoop + lucky route defaulting)');
      }
    } catch (e) {
      log.error({ err: (e as Error)?.message }, 'loop switch failed');
      // A failed mount may leave the service/effect half-registered — unwind
      // the fiber so the slot and the 'agentLoop' service name come free.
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
 * concrete factory mounts at startup, and the config watcher swaps ownership
 * on flips without a restart. The subscription is disposed with the plugin
 * fiber.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  void config;
  ctx.effect(() => {
    let disposed = false;
    let offConfig: (() => void) | undefined;
    const sw = new LoopSwitch(ctx);

    void (async () => {
      // Boot: mount whichever factory the knob names. (The patch layer keeps
      // the static agent-loop row disabled because bundle-row mount order is
      // not guaranteed — the switch is the single owner of the slot.)
      await sw.syncTo(await readLoopDefault());
      // Watch the knob for flips without restart. Contained: a watcher
      // failure only means restart-required switching.
      try {
        offConfig = (await import('lucky/dist/config/index.js')).onConfigChange((cfg) => {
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
