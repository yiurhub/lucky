/** Desktop host lifecycle over the IPC channel — lucky's side of the protocol
 *  in `@lucky/contracts/host.js`, dsh's `apps/desktop-host` shape: the child
 *  reports readiness and fatal failures over IPC instead of being polled, the
 *  shell's shutdown is answered with a completion, and the shell can lock
 *  request admission and inspect live work around an update install.
 *
 *  Installed only when the process was spawned with an IPC channel
 *  (`process.send`) — a terminal `lucky serve` has nobody to talk to. */

import type { AgentContext, AgentHandle, AgentJobsService } from '@lucky/agent-contract'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-client-connection'
// The `schedule` activity family is merged into the workspace vocabulary by
// the schedule plugin's own types; this import is load-bearing.
import type {} from '@deepseek-ai/dsh-schedule'
import type {} from '@deepseek-ai/dsh-workspace'
import type { DesktopHostEvent, DesktopHostRequest } from '@lucky/contracts/host.js'
import { onBootState } from '@lucky/bootstrap'
import { getAgentContext } from '@lucky/agent-runtime'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import { isAdmissionLocked, lockAdmission, unlockAdmission } from './concurrency.js'

const log = logger('desktop')

/** Flush one host event to the shell; resolves once the channel took it. */
function send(event: DesktopHostEvent): Promise<void> {
  return new Promise((resolve) => {
    if (!process.connected || process.send === undefined) {
      resolve()
      return
    }
    process.send(event, () => { resolve() })
  })
}

/** Startup-failure report for the shell's own fatal paths. Callers that exit
 *  the process await it first — a send racing process.exit is a lost message. */
export function sendFatal(message: string, diagnostic?: string): Promise<void> {
  return send({ type: 'fatal', message, ...(diagnostic === undefined ? {} : { diagnostic }) })
}

/** Teardown acknowledgement — the answer a requested shutdown owes the shell. */
export function sendShutdownComplete(): Promise<void> {
  return send({ type: 'shutdown-complete' })
}

function isDesktopHostRequest(message: unknown): message is DesktopHostRequest {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'shutdown':
      return true
    case 'update-tasks':
      return Number.isSafeInteger(candidate.requestId)
        && ['inspect', 'lock', 'unlock'].includes(String(candidate.action))
    case 'quit-inspection':
      return Number.isSafeInteger(candidate.requestId)
    default:
      return false
  }
}

/** Whether stopping the host now would interrupt work: a generating or
 *  tool-running agent (including subagents and turns waiting for approval),
 *  queued inbox messages, or a running or stopping background job. */
function hasActiveTasks(live: AgentHandle[], jobs: AgentJobsService): boolean {
  return live.some(agent => agent.status === 'running'
    || (agent.inbox?.nextTurn.length ?? 0) > 0 || (agent.inbox?.nextStep.length ?? 0) > 0)
    || [undefined, ...live].some(agent => jobs.list(agent?.id)
      .some(job => job.status === 'running' || job.status === 'stopping'))
}

/** Task services, or a throw the shell reads as "host unavailable" — the
 *  contract dsh's desktop-host keeps with its own shell. */
function taskServices(ctx: AgentContext): { agents: AgentContext['agents']; jobs: AgentJobsService } {
  const jobs = ctx.jobs
  if (jobs === undefined) throw new Error('desktop update: task services are unavailable')
  return { agents: ctx.agents, jobs }
}

/** The dsh host's own web server refuses requests while the admission lock is
 *  held — dsh's desktop-host installs the same `connection/request` listener,
 *  so a session started from the embedded dsh UI cannot slip in mid-handoff.
 *  Re-registered when the supervised host restarts (a new ctx). */
let admittedCtx: AgentContext | undefined
const dshPending = new Set<Promise<void>>()
function ensureDshAdmission(ctx: AgentContext): void {
  if (admittedCtx === ctx) return
  admittedCtx = ctx
  ctx.on('connection/request', (_request, response, next) => {
    if (isAdmissionLocked()) {
      response.writeHead(503)
      response.end()
      return
    }
    let release: () => void = () => {}
    const finished = new Promise<void>((resolve) => { release = resolve })
    dshPending.add(finished)
    void next().finally(() => {
      dshPending.delete(finished)
      release()
    })
  })
}

/** Inspect active work, lock admission for an update handoff (refuse new
 *  requests, drain the admitted ones), or recover the lock. */
async function updateTasks(action: 'inspect' | 'lock' | 'unlock'): Promise<boolean> {
  if (action === 'unlock') unlockAdmission()
  const ctx = await getAgentContext()
  ensureDshAdmission(ctx)
  if (action === 'lock') await Promise.all([lockAdmission(), ...dshPending])
  const { agents, jobs } = taskServices(ctx)
  return hasActiveTasks(agents.list(), jobs)
}

/** What quitting now would affect: active work, and whether a loaded session
 *  holds a scheduled reminder whose timer is armed in this process. */
async function inspectQuit(): Promise<{ activeTasks: boolean; scheduledTasks: boolean }> {
  const ctx = await getAgentContext()
  const { agents, jobs } = taskServices(ctx)
  const live = agents.list()
  const activeTasks = hasActiveTasks(live, jobs)
  let scheduledTasks = false
  for (const agent of live) {
    const activity = await ctx.waterfall<Array<{ kind: string }>>('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
    if (activity.some(entry => entry.kind === 'schedule')) {
      scheduledTasks = true
      break
    }
  }
  return { activeTasks, scheduledTasks }
}

/**
 * @param hooks - `shutdown` runs the process's own teardown for a shell
 *   request; `url` is the address the booted application answers at.
 */
export function installDesktopChannel(hooks: { shutdown: (signal: string) => Promise<void>; url: string }): void {
  if (process.send === undefined) return
  process.on('message', (message: unknown) => {
    if (!isDesktopHostRequest(message)) return
    if (message.type === 'shutdown') {
      void hooks.shutdown('desktop')
      return
    }
    if (message.type === 'update-tasks') {
      const { requestId, action } = message
      void (async () => {
        try {
          await send({ type: 'update-tasks', requestId, active: await updateTasks(action) })
        } catch (error) {
          await send({ type: 'update-tasks', requestId, active: true, error: errorMessage(error) })
        }
      })().catch((error: unknown) => { log.warn({ err: errorMessage(error) }, 'update-tasks answer failed') })
      return
    }
    const { requestId } = message
    void (async () => {
      try {
        await send({ type: 'quit-inspection', requestId, ...await inspectQuit() })
      } catch (error) {
        // The shell treats an unknown state as interruptible work.
        await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false, error: errorMessage(error) })
      }
    })().catch((error: unknown) => { log.warn({ err: errorMessage(error) }, 'quit-inspection answer failed') })
  })
  // The shell opens its windows as soon as the web head answers — dsh's shape:
  // the app is the served document, and the renderer's connection dot reports
  // the agent's readiness. Waiting for every background boot phase (skills,
  // plugins, knowledge…) before showing a window made startup feel slow; those
  // phases keep settling behind the UI exactly as they do for a browser tab.
  readyUrl = hooks.url
  readySent = false
  // A failed boot — the dsh phase exits loud, no degraded mode — is reported
  // over IPC before the process ends, so the shell is not left with stderr
  // bytes alone.
  onBootState((state) => {
    if (state.status === 'failed') void sendFatal(state.message ?? 'lucky boot failed')
  })
}

/** The URL a `web`/`serve` listener answers on, once it is bound. */
let readyUrl: string | null = null
let readySent = false

/** Report the listener bind to the shell. Called after the socket is listening:
 *  announcing first is what turned a taken port into a tab per respawn. */
export function sendDesktopReady(): void {
  if (readySent || readyUrl === null) return
  readySent = true
  void send({ type: 'ready', url: readyUrl })
}
