/** Per-startup setup (CC `entrypoints/setup.ts` parity). Runs the
 *  one-time init (config + permissions + session + persona + agents),
 *  then fires the async hot-load phases. The dsh host (phase `dsh`) owns the
 *  plugin rows — cron engine lifecycle + gateway engine live there now.
 *  Both the serve entry (`src/index.ts`) and the HTTP API (`src/api/server.ts`)
 *  call `setup()` so neither has to know the order of phases. */
import type { AgentContext } from '@lucky/agent-contract'
import { initOnce } from './init.js'
import { getDefaultCwd } from '@lucky/settings/store.js'
import { initDefaultLive2DModel } from '@lucky/live2d'
import { initKnowledge, forgetSessionNotes, pruneSessionNotes } from '@lucky/memory'
import { initDefaultSkills } from '@lucky/skill'
import { registerAgent } from '@lucky/agent/index.js'
import { forgetMissingSessions, getActiveSessionId } from '@lucky/session'
import logger from '@lucky/util-core/logger.js'
import {
  registerPhase,
  markPhaseRunning,
  markPhaseReady,
  markPhaseFailed,
  markBootRunning,
  markBootReady,
  markBootFailed,
  onBootState,
  getBootState,
} from './state.js'
import { errorMessage } from '@lucky/util-core/errors.js'

const log = logger('scheduler')

/** Everything that must exist on a freshly booted dsh tree: the default
 *  "main" session, the provider store, the retired effort domain, the inbound
 *  gateway bridge, and the external MCP mount pool. Registered as the host's
 *  boot hook (`setDshBootHook`) rather than inlined in the dsh phase, so the
 *  host supervisor re-runs it after a restart — a rebooted tree ends up wired
 *  exactly like the first one. */
/** Apply the launch's permission mode to every session this host serves.
 *
 *  `DSH_PERMISSION_MODE` is what dsh COMPOSES its sandbox and approval rows
 *  from, but a persisted `permission.defaultPreset` (dsh's own settings, which
 *  its picker writes) outranks the composed default when a session is pinned —
 *  so a launch flag that only set the env would still run every session at
 *  whatever preset was last chosen. This is dsh's own switch on each session —
 *  the call `permissions.setMode` and dsh's `/permission` command
 *  make — applied to the sessions that exist now and to each one created
 *  after. */
function applyLaunchPermissionMode(ctx: AgentContext): void {
  // Only a launch that NAMED a mode carries the env at all, so a plain start
  // leaves every session's own preset alone.
  const preset = process.env.DSH_PERMISSION_MODE
  if (!preset) return
  const pp = ctx.permissionPresets
  if (pp === undefined) return
  const apply = (session: unknown): void => {
    try {
      pp.set(session, preset)
    } catch (e) {
      log.warn({ err: errorMessage(e), preset }, 'launch permission mode not applied to a session')
    }
  }
  for (const session of ctx.sessions.list()) apply(session)
  ctx.on('session/created', (session: unknown) => { apply(session) })
}

/** Lucky's post-boot wiring, handed to whichever agent adapter is configured;
 *  it reads only the contract tree. */
async function bootAgentRuntime(): Promise<void> {
  const { getAgentContext } = await import('@lucky/agent-runtime')
  const bridgeCtx = await getAgentContext()
  // Ensure the default "main" session exists in the dsh store so the
  // session list has one immediately (idempotent — a legacy row or an
  // existing log is left alone). Anchored to the configured default
  // working directory, else the backend's cwd: the dsh sidebar groups
  // sessions by workspace, and a cwd-less session never appears in any
  // workspace list.
  // A deleted `main` stays deleted: materializing the default seat is not a
  // reason to bring back a session somebody removed.
  if (!(await bridgeCtx.sessionConsole.isDeleted('main'))) {
    await bridgeCtx.sessionConsole.create({ id: 'main', cwd: getDefaultCwd() ?? process.cwd() })
  }
  // Now that the store lists what exists, drop what sessions that are gone
  // left behind: their config bindings (persona + list UI state) and their own
  // notes files. A removal lucky never saw announce itself leaves both — dsh
  // archives a session with no live twin silently. One boot, one read of the
  // authoritative id list; a healthy store leaves everything untouched.
  const liveSessions = await bridgeCtx.sessionConsole.ids()
  forgetMissingSessions(liveSessions)
  // Provider store boot and stale-note pruning are independent: run them
  // together so the provider bridge does not wait on filesystem work.
  // Throws through — no host, no providers.
  await Promise.all([
    import('@lucky/providers').then(({ initProvidersBridge }) => initProvidersBridge(getAgentContext)),
    pruneSessionNotes(liveSessions),
  ])
  // The inbound gateway bridge is the gateway plugin's own dsh-side service
  // (`provideGatewayBridge` in @lucky/dsh-core); this hook no longer carries it.
  // A disposal is the only removal dsh announces: drop that session's own
  // notes with it, or they outlive the session they belong to. Config
  // bindings are NOT dropped here — a disposed session is not always a
  // deleted one (a host restart disposes every session it held), so they go
  // with lucky's own delete path, and the missing-session sweep collects
  // whatever a removal from another surface left behind.
  bridgeCtx.on('session/disposed', (session: { header: { id: unknown } }) => {
    void forgetSessionNotes(String(session.header.id))
  })
  // Warm only the cheap header fold and the active session off the request
  // path: replaying every session log at boot saturated the loop right as the
  // windows opened (multi-second first responses). Other rows hydrate lazily.
  void (async () => {
    const svc = bridgeCtx.sessionConsole
    await svc.list({ light: true }).catch(() => undefined)
    const active = getActiveSessionId()
    if (active !== null) {
      const views = await svc.views(active).catch(() => undefined)
      await svc.stats(active, views).catch(() => undefined)
    }
  })().catch((e: unknown) => { log.warn(`session prewarm failed: ${errorMessage(e)}`) })

  // MCP servers live in the agent layer's own manager (mounted by the dsh
  // profile). The manager's status relay lives in the dsh adapter plugin, one
  // listener per host tree.
  // First boot seeds the default skill source through the agent layer's skill
  // store (the contract seam); initDefaultSkills is a no-op once any skill exists.
  // Warm the catalog immediately and again after seeding so the first console
  // open hits the registry's warm catalog instead of walking on the request path.
  const skillStore = bridgeCtx.skillStore
  if (skillStore) {
    const prewarmSkillCatalog = async (): Promise<void> => {
      try {
        await skillStore.list()
      } catch (e) {
        log.warn({ err: errorMessage(e) }, 'skill catalog prewarm failed')
      }
    }
    void prewarmSkillCatalog()
    void (async () => {
      try {
        await initDefaultSkills(skillStore)
      } catch (e) {
        log.warn({ err: errorMessage(e) }, 'default skill seed failed')
      }
      await prewarmSkillCatalog()
    })()
  }
  // The persona panel's disk cards are read on every open; warm the cache once.
  void import('@lucky/persona').then(({ listPersonas }) => listPersonas()).catch(() => undefined)
  // The launch's own permission mode, if it named one.
  applyLaunchPermissionMode(bridgeCtx)
}

/** Async hot-load phase. Each phase runs fire-and-forget after registration
 *  so the HTTP listener can bind before any of them settle — Hermes loads
 *  MCP/skills/memory the same way (background, never blocking boot). */
type PhaseFn = () => Promise<unknown> | void

/** Boot the process: register every phase synchronously, fire them all
 *  asynchronously, then return immediately.
 *  The HTTP listener can bind before any phase settles — Hermes parity. */
export async function setup(): Promise<void> {
  markBootRunning()
  await initOnce()

  // Register the default "main" agent in the in-memory registry so
  // listAgents() always includes it — the `<team>` roster, peer dispatch
  // (@main) and GET /agents all read from the registry. Pure in-memory
  // Map set; no disk write, no agent-store roundtrip. Idempotent.
  // The session row itself materializes in the dsh store when the host
  // boots (the dsh phase below) — a host-less boot has no session store.
  registerAgent({
    name: 'main',
    sessionId: 'main',
    description: "user's primary session",
    status: 'idle',
  })

  // Reattach persisted agent defs (~/.lucky/agents/*.json) into the in-memory
  // registry at boot so the registry and HTTP both list the user's saved
  // agents immediately (previously only GET /agents reattached them, so the
  // list showed just "main"). Read-only scan; `registerAgent` recomputes the
  // runtime fields. Idempotent — skips names already registered. Runs
  // alongside phase startup; setup still resolves only once it finishes.
  const persistedAgents = loadPersistedAgents()

  const phases: Array<[string, PhaseFn, string?]> = [
    ['live2d', () => { initDefaultLive2DModel() }],
    ['knowledge', () => initKnowledge()],
    [
      'agent',
      async () => {
        // The configured agent runtime boots in-process through its adapter
        // (dsh is the default, another engine is a package the config names).
        // It is the ONLY runtime form — no host, no tools, no providers, no
        // turns — so a boot failure fails the whole boot loud (markBootFailed
        // + exit), never a degraded partial runtime. Nothing exits on a LATER
        // death: the host supervisor watches the port and reboots the tree,
        // re-running everything below.
        try {
          const { startAgentRuntime } = await import('@lucky/agent-runtime')
          await startAgentRuntime({ bootHook: bootAgentRuntime })
        } catch (e) {
          markBootFailed(`agent runtime boot failed: ${errorMessage(e)}`)
          log.error({ err: errorMessage(e) }, 'agent runtime boot failed — exiting (no degraded mode)')
          setTimeout(() => process.exit(1), 100) // let the log/state flush
          throw e
        }
      },
      'booting',
    ],
    // No agent-compile phase: turns run on the dsh host's own loop
    // (src/dsh/loop.ts drives ctx.agents), and scheduled work is dsh-native
    // (session schedules + the job_* tools).
  ]
  // Register every phase up-front so awaitAllPhases() (lucky init) sees the
  // full set; the state machine observes completion via the per-phase wrapper
  // below. Phases are fire-and-forget — serve binds the port and prints its
  // ready line without waiting on them (Hermes parity).
  for (const [name, _fn, detail] of phases) registerPhase(name, detail)

  for (const [name, fn, _detail] of phases) {
    void (async () => {
      markPhaseRunning(name)
      try {
        await fn()
        markPhaseReady(name)
      } catch (e) {
        log.warn({ phase: name, err: errorMessage(e) }, 'boot phase failed — continuing')
        markPhaseFailed(name, errorMessage(e))
      }
    })()
  }

  // The boot is "ready" once every phase is no longer `pending`. The HTTP
  // listener binds immediately; the boot state flips to ready when
  // the last phase settles.
  (() => {
    const tick = (): void => {
      const s = getBootState()
      const ps = Object.values(s.phases)
      const allSettled = ps.length > 0 && ps.every(p => p.status === 'ready' || p.status === 'failed')
      if (allSettled) markBootReady()
    }
    const off = onBootState(tick)
    void off
  })()
  await persistedAgents
}

/** Reattach persisted agent defs into the in-memory registry (see the call
 *  site above). `listAgentDefs` is mtime-cached, so repeated boots are cheap;
 *  the scan never writes — runtime fields (status / timestamps) stay
 *  recomputed by `registerAgent` on load. */
async function loadPersistedAgents(): Promise<void> {
  const { listAgentDefs } = await import('./agent-store.js')
  const { getAgent, registerAgent } = await import('@lucky/agent/registry.js')
  const defs = await listAgentDefs()
  for (const def of defs) {
    if (getAgent(def.name)) continue
    registerAgent({ ...def, status: 'idle' })
  }
}
