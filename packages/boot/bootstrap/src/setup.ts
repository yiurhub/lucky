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
import { migrateLegacyMcpServers } from '@lucky/mcp/index.js'
import { registerAgent } from '@lucky/agent/index.js'
import { createSession, forgetMissingSessions, isDeleted, listSessionIds } from '@lucky/session/sessions.js'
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
 *  the call `PUT /api/v1/permissions/mode` and dsh's `/permission` command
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
  if (!(await isDeleted('main'))) {
    await createSession('main', undefined, undefined, getDefaultCwd() ?? process.cwd())
  }
  // Now that the store lists what exists, drop what sessions that are gone
  // left behind: their config bindings (persona + list UI state) and their own
  // notes files. A removal lucky never saw announce itself leaves both — dsh
  // archives a session with no live twin silently. One boot, one read of the
  // authoritative id list; a healthy store leaves everything untouched.
  const liveSessions = await listSessionIds()
  forgetMissingSessions(liveSessions)
  await pruneSessionNotes(liveSessions)
  // Provider store boot: the dsh settings section is the durable
  // fact source; a first-boot providers.json is imported once and
  // deleted. Throws through — no host, no providers.
  const { initProvidersBridge } = await import('@lucky/providers')
  await initProvidersBridge(getAgentContext)
  // One-shot: fold the removed lucky-effort plugin's stored levels
  // into the sessions' request/header bindings, then drop its unit.
  const { migrateEffortDomain } = await import('@lucky/session/effort-migration.js')
  await migrateEffortDomain()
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
  // Warm the session list off the request path: the first fold of a cold log
  // set is the slow part, and every window's startup no longer waits for it
  // (the active id has its own cheap route).
  void (async () => {
    const [
      { listSessions, listSessionsLight, getActiveSessionId },
      { computeSessionStats, sessionViews },
    ] = await Promise.all([
      import('@lucky/session'),
      import('@lucky/session/stats.js'),
    ])
    // The light list is what the Sessions page asks for; warm its header fold
    // before the heavier stats/views warm-up below.
    await listSessionsLight().catch(() => undefined)
    // The active row is what a window paints first; warm it before the rest.
    const active = getActiveSessionId()
    if (active !== null) {
      await sessionViews(active).catch(() => undefined)
      await computeSessionStats(active).catch(() => undefined)
    }
    const rows = await listSessions()
    // Warm dsh's five-slot observation cache and the version-keyed stats
    // before a window asks; otherwise the first sessions page pays the fold.
    await Promise.allSettled(rows.map(row => sessionViews(row.id)))
    // Only the first few rows are visible above the fold; the per-row
    // hydration on the page fills the rest without a 12s background sweep.
    await Promise.allSettled(rows.slice(0, 3).map(row => computeSessionStats(row.id)))
  })().catch((e: unknown) => { log.warn(`session prewarm failed: ${errorMessage(e)}`) })

  // MCP servers live in the agent layer's own manager (mounted by the dsh
  // profile). One boot imports the retired lucky-side store into it; a broken
  // legacy file fails nothing. The manager's status relay lives in the dsh
  // adapter plugin, one listener per host tree.
  await migrateLegacyMcpServers()
  // Warm the engine's skill catalog in the background: its first registry
  // walk costs seconds, and the Skills panel would otherwise pay for it on
  // the first open. The catalog is the agent integration's (skillStore); a
  // tree without one skips the warm-up.
  void getAgentContext().then(ctx => ctx.skillStore?.list()).catch(() => undefined)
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
  // runtime fields. Idempotent — skips names already registered.
  await loadPersistedAgents()

  const phases: Array<[string, PhaseFn, string?]> = [
    ['live2d', () => { initDefaultLive2DModel() }],
    ['knowledge', () => initKnowledge()],
    ['skills', () => initDefaultSkills()],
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
    // Lucky's own host plugin tree. It is independent of the dsh tree and
    // fails soft per plugin: a broken install must not take the backend down.
    [
      'plugins',
      async () => {
        const { bootLuckyPlugins } = await import('@lucky/plugin-host')
        const result = await bootLuckyPlugins()
        if (result.failed.length > 0) log.warn({ failed: result.failed }, 'lucky host plugins failed')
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
}

/** Reattach persisted agent defs into the in-memory registry (see the call
 *  site above). `listAgentDefs` is mtime-cached, so repeated boots are cheap;
 *  the scan never writes — runtime fields (status / pendingApproval /
 *  pendingCommand) stay recomputed by `registerAgent` on load. */
async function loadPersistedAgents(): Promise<void> {
  const { listAgentDefs, hydrateAgentFromDef } = await import('./agent-store.js')
  const { getAgent, registerAgent } = await import('@lucky/agent/registry.js')
  const defs = await listAgentDefs()
  for (const def of defs) {
    if (getAgent(def.name)) continue
    registerAgent({ ...(await hydrateAgentFromDef(def)), status: 'idle' })
  }
}
