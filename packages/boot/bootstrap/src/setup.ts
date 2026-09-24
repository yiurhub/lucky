/** Per-startup setup (CC `entrypoints/setup.ts` parity). Runs the
 *  one-time init (config + permissions + session + persona + agents),
 *  then fires the async hot-load phases. The dsh host (phase `dsh`) owns the
 *  plugin rows — cron engine lifecycle + gateway engine live there now.
 *  Both the serve entry (`src/index.ts`) and the HTTP API (`src/api/server.ts`)
 *  call `setup()` so neither has to know the order of phases. */
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { formatSessionReferenceMention } from '@deepseek-ai/dsh-session-reference'
// Type-only, load-bearing: the ambient `ctx.sessionController` typing rides
// this module's cordis merge.
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller'
import { initOnce } from './init.js'
import { attachWorkspace } from '@lucky/dsh-core/loop.js'
import { getDefaultCwd } from '@lucky/settings/store.js'
import { initDefaultLive2DModel } from '@lucky/live2d'
import { initKnowledge, forgetSessionNotes, pruneSessionNotes } from '@lucky/memory'
import { initDefaultSkills } from '@lucky/skill'
import { loadExternalMcpTools } from '@lucky/mcp/index.js'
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

/** Per-turn extras the gateway bridge carries. `onDelta` receives the turn's
 *  streaming content deltas (platform progressive edit), an empty one marking
 *  the break between two assistant segments; `images` rides the dsh attachment
 *  admission as native image blocks. */
interface BridgeTurnOptions {
  onDelta?: (delta: string) => void
  images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>
  /** Every other attachment the platform sent, committed verbatim to the dsh
   *  attachment store so the turn reads them as file blocks. */
  files?: Array<{ data: Uint8Array; name?: string }>
  /** The instance asked for dsh's unattended stance: the turn's session is
   *  established under the `never` approval policy, so no approval is put to a
   *  chat that cannot answer one. Absent leaves the session as dsh has it. */
  unattended?: boolean
}

/** Drive one gateway turn (streaming consumption, same seam as the
 *  non-streaming chat branch) so a failed turn's error tips-frame surfaces as
 *  the reply instead of collapsing to an empty string. Permissions are dsh's
 *  own: the session runs under the preset dsh pinned at creation, unless the
 *  instance runs unattended (see {@link BridgeTurnOptions.unattended}). `chat:
 *  false` keeps the session off lucky's chat surface — a platform chat has no
 *  window to answer a park, so approval requests stay on dsh's answerer
 *  chain, which fails closed. */
async function gatewayTurn(sessionId: string, text: string, opts: BridgeTurnOptions): Promise<string> {
  const { invoke } = await import('@lucky/dsh-core/loop.js')
  try {
    const prompt = await rewriteSessionMentions(sessionId, text)
    const gen = (await invoke(prompt, {
      sessionId,
      streaming: true,
      chat: false,
      unattended: opts.unattended,
      images: opts.images,
      files: opts.files,
    })) as AsyncGenerator<{ type: string; data: unknown }>
    let out = ''
    let error = ''
    let needsBreak = false
    for await (const f of gen) {
      if (f.type === 'content') {
        const d = f.data as string | { content?: string }
        const delta = typeof d === 'string' ? d : (d.content ?? '')
        if (delta) {
          // Hermes `_stream_needs_break`: the separator is charged to the next
          // real text only, so back-to-back tool steps never stack blank lines.
          if (needsBreak && delta.trim()) {
            out += '\n\n'
            needsBreak = false
          }
          out += delta
          opts.onDelta?.(delta)
        }
      } else if (f.type === 'tool_call') {
        // Hermes turn_tool_round fires the delta callback with None before tool
        // execution: text before the tool is one segment, text after it the next.
        needsBreak = true
        opts.onDelta?.('')
      } else if (f.type === 'tips') {
        const d = f.data as { content?: string; type?: string }
        if (d.type === 'error' && !error) error = d.content ?? 'turn failed'
      }
    }
    if (!out && error) {
      log.warn({ err: error, sessionId }, 'gateway agent turn failed')
      return error
    }
    return out
  } catch (e: unknown) {
    log.warn({ err: errorMessage(e), sessionId }, 'gateway agent turn failed')
    throw e
  }
}

/** Create the session a gateway conversation runs in — the dsh-native way.
 *  dsh's session controller is the seam its own client calls for a new
 *  conversation: it mints the id and establishes the session, and the id it
 *  returns is what the instance binds. Nothing lucky-side derives or reuses an
 *  id, so a deleted conversation can never come back as a suffixed successor. */
async function createGwSession(): Promise<string> {
  const { getDshContext } = await import('@lucky/dsh-core/host.js')
  const ctx = await getDshContext()
  const controller: SessionController = ctx.sessionController
  const cwd = getDefaultCwd()
  const { sessionId } = await controller.create({ cwd: cwd ?? process.cwd() })
  // The controller's cwd route records the header only; membership is what
  // dsh's own workspaceId route adds.
  await attachWorkspace(ctx, String(sessionId), cwd)
  return String(sessionId)
}

/** dsh session-reference face — discovery rides the official resolver; the
 *  canonical mention comes from the official formatter, and the host's
 *  session-reference pre-step consumes mentions out of the prompt. */
interface SessionReferenceResolverFace {
  listCandidates(
    agent: unknown,
    query?: string,
    limit?: number,
    signal?: AbortSignal
  ): Promise<Array<{ sessionId: string; label: string }>>
}

const BARE_MENTION = /(^|\s)@([^\s@[]+)/g

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Deterministic bare-`@label` rewrite for gateway prompts: only a resolver
 *  discovery returning exactly one candidate matching the label (title or
 *  session id) becomes the canonical `@[label](dsh-session:…)` mention the
 *  pre-step consumes; ambiguous, unmatched, or unavailable cases leave the
 *  text untouched. A not-yet-established gateway session (first message)
 *  has no agent to rank by and passes through the same way. */
async function rewriteSessionMentions(sid: string, text: string): Promise<string> {
  if (!text.includes('@')) return text
  try {
    const { getDshContext } = await import('@lucky/dsh-core/host.js')
    const ctx = (await getDshContext()) as {
      sessionReferenceResolver?: SessionReferenceResolverFace
      agents?: { get(id: unknown): unknown }
    }
    const resolver = ctx.sessionReferenceResolver
    const agent = ctx.agents?.get(SessionId(sid))
    if (!resolver || !agent) return text
    const labels = new Set([...text.matchAll(BARE_MENTION)].map(m => m[2]))
    let out = text
    for (const label of labels) {
      const candidates = await resolver.listCandidates(agent, label).catch(() => [])
      const exact = candidates.filter(c => c.label === label || c.sessionId === label)
      if (exact.length !== 1) continue
      const mention = formatSessionReferenceMention({
        sessionId: exact[0].sessionId as SessionId,
        label: exact[0].label,
      })
      out = out.replace(new RegExp(`(^|\\s)@${escapeRegExp(label)}(?=$|\\s)`, 'g'), `$1${mention}`)
    }
    return out
  } catch {
    return text
  }
}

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
function applyLaunchPermissionMode(ctx: Context): void {
  // Only a launch that NAMED a mode carries the env at all, so a plain start
  // leaves every session's own preset alone.
  const preset = process.env.DSH_PERMISSION_MODE
  if (!preset) return
  const pp = ctx.get('permissionPresets') as { set(session: unknown, name: string): void } | undefined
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

async function bootDshRuntime(): Promise<void> {
  const { getDshContext } = await import('@lucky/dsh-core/host.js')
  const bridgeCtx = await getDshContext()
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
  await initProvidersBridge(getDshContext)
  // One-shot: fold the removed lucky-effort plugin's stored levels
  // into the sessions' request/header bindings, then drop its unit.
  const { migrateEffortDomain } = await import('@lucky/session/effort-migration.js')
  await migrateEffortDomain()
  // Inbound gateway bridge — @lucky/dsh-gateway resolves
  // `luckyAgentBridge` per platform message and drives the SAME turn
  // seam the chat route uses (dsh/loop invoke). Permissions are dsh's:
  // the session keeps the preset dsh pinned at creation.
  // A disposal is the only removal dsh announces: drop that session's own
  // notes with it, or they outlive the session they belong to. Config
  // bindings are NOT dropped here — a disposed session is not always a
  // deleted one (a host restart disposes every session it held), so they go
  // with lucky's own delete path, and the missing-session sweep collects
  // whatever a removal from another surface left behind.
  bridgeCtx.on('session/disposed', (session: { header: { id: unknown } }) => {
    void forgetSessionNotes(String(session.header.id))
  })
  bridgeCtx.provide('luckyAgentBridge', {
    createSession: (): Promise<string> => createGwSession(),
    turn: async (
      sessionId: string,
      text: string,
      opts: BridgeTurnOptions = {},
    ): Promise<{ sessionId: string; reply: string }> => {
      // The instance's session while it still exists — a bound
      // conversation deleted mid-flight gets a fresh one instead of
      // answering from a session no surface lists.
      const sid = (await isDeleted(sessionId)) ? await createGwSession() : sessionId
      return { sessionId: sid, reply: await gatewayTurn(sid, text, opts) }
    },
  })
  // External MCP pool — the mounts live on the host's ctx.tools, so this
  // runs here (the host IS the dependency) and settles before the first
  // turn can bind its tool catalog. A broken MCP server fails its boot,
  // never the agent. Never throws.
  await loadExternalMcpTools()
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
      'dsh',
      async () => {
        // dsh host boots in-process on dsh web's own default port. It is the ONLY
        // runtime form — no host, no tools, no providers, no turns — so a
        // boot failure fails the whole boot loud (markBootFailed + exit),
        // never a degraded partial runtime. Nothing exits on a LATER death:
        // the host supervisor (host.ts) watches the port and reboots the tree,
        // re-running everything below.
        try {
          const { startDshHost, setDshBootHook } = await import('@lucky/dsh-core/host.js')
          setDshBootHook(bootDshRuntime)
          await startDshHost()
        } catch (e) {
          markBootFailed(`dsh host boot failed: ${errorMessage(e)}`)
          log.error({ err: errorMessage(e) }, 'dsh host boot failed — exiting (no degraded mode)')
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
