/**
 * Global EventEmitter extended with `onAny` so a single subscriber can
 * observe every event. Named listeners run before `onAny` listeners;
 * a throwing `onAny` listener is swallowed so it cannot break the bus.
 */
import { EventEmitter } from 'events'

type AnyListener = (event: string, payload: unknown) => void

class BusWithAny extends EventEmitter {
  private readonly anyListeners = new Set<AnyListener>()

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const result = super.emit(event, ...args)
    const payload = args[0]
    for (const fn of this.anyListeners) {
      try {
        fn(String(event), payload)
      } catch {
        /* a misbehaving listener must not break the rest */
      }
    }
    return result
  }

  /** Subscribe to every event the bus fires. Returns the unsub fn. */
  onAny(fn: AnyListener): () => void {
    this.anyListeners.add(fn)
    return () => {
      this.anyListeners.delete(fn)
    }
  }

  offAny(fn: AnyListener): void {
    this.anyListeners.delete(fn)
  }
}

export const bus = sharedBus()
bus.setMaxListeners(50)

/** Cross-build singleton bridge (host.ts parity): the backend boots this
 *  module from src (tsx dev) while dsh plugins import its dist copy — two
 *  module instances. Sharing one bus instance on a Symbol.for global keeps
 *  plugin-fired events (cron:result, skill:suggest) visible to src-side
 *  subscribers (the WS bridge) in dev as well as prod. */
function sharedBus(): BusWithAny {
  const KEY = Symbol.for('lucky.eventBus')
  const g = ((globalThis as Record<symbol, { bus?: BusWithAny } | undefined>)[KEY] ??= {})
  return (g.bus ??= new BusWithAny())
}

export const EVENTS = {
  /** A cron job fired and its turn is starting. Payload:
   *  { sessionId, jobId, jobName, triggeredAt }. The WS bridge relays it so
   *  the agents window can render the cron-trigger artifact row. */
  CRON_TRIGGERED: 'cron:triggered',
  /** A cron run produced a skill suggestion (aioncore SkillSuggestDetector
   *  parity — the agent wrote <workspace>/SKILL_SUGGEST.md). Payload:
   *  { sessionId, jobId, cron_job_id, name, description, skill_content }. */
  SKILL_SUGGEST: 'skill:suggest',
  /** Background bash task finished (natural exit, killed, or spawn failure). */
  BG_TASK_DONE: 'bg:task:done',
  /** Streaming data chunk from a running background bash task. */
  BG_TASK_OUTPUT: 'bg:task:output',
  /** Background AGENT run (send_message / subagent run_in_background) settled.
   *  Payload: { id, agentName, sessionId, parentSessionId, result?, error? }.
   *  The result is also written back into `parentSessionId` as a system
   *  message; this event lets the WS consumers surface completion live. */
  AGENT_DONE: 'agent:done',
  /** CC AgentSummary parity — a background agent's periodic 3-5 word progress
   *  summary (forked every ~30s). Payload: { id, agentName, summary }. The
   *  live2d reads it off the registry poll and the WS bridge. */
  AGENT_PROGRESS: 'agent:progress',
  /** A turn parked on a tool approval with no live chat stream to surface it
   *  through (subagent / cron / task / background). Payload:
   *  { sessionId, agentName, approvals }. live2d consumes it via the WS
   *  bridge. Resolving resumes the parked session with
   *  `resumeTurn(sessionId, verdict)` (inline driver). */
  APPROVAL_PENDING: 'approval:pending',
  /** A parked approval/ask was settled from ANY channel (OS window, dsh
   *  inline card, timeout, supersede). Payload: { sessionId }. The WS bridge
   *  forwards it so a still-open OS approval/ask window for that session
   *  dismisses itself instead of accepting a second, stale verdict. */
  APPROVAL_SETTLED: 'approval:settled',
  SKILL_INSTALL_PROGRESS: 'skill:install:progress',
  /** The connected agent runtime's state changed (ready, port, entry URL,
   *  generation) — adapters and the runtime emit it so surfaces follow without
   *  polling. No payload; readers call getAgentRuntimeInfo(). */
  AGENT_RUNTIME_CHANGED: 'agent:runtime-changed',
  /** A turn lucky's chat did not drive settled with a spoken reply — the dsh
   *  web UI, cron, a platform bridge. Payload: { sessionId, text }. Those
   *  turns stream to no surface that speaks: the pet speaks its OWN turns from
   *  the live stream as they arrive, so this hands the settled reply to the
   *  window that follows the session, which speaks it with the model's mouth. */
  TTS_SPEAK: 'tts:speak',
  /** One wire frame of a chat turn or session frame tap. Payload:
   *  { requestId, sessionId, frame }. The WS bridge relays it addressed by
   *  requestId so the requesting stream reassembles its own frames. */
  CHAT_FRAME: 'chat:frame',
  /** A chat turn or session frame tap finished. Payload: { requestId, sessionId }. */
  CHAT_DONE: 'chat:done',
  /** A chat turn or session frame tap failed. Payload:
   *  { requestId, sessionId, error }. */
  CHAT_ERROR: 'chat:error',
  /** A tool's enabled state toggled from the settings UI. */
  TOOL_ENABLED_CHANGED: 'tool:enabled-changed',
  SKILL_ENABLED_CHANGED: 'skill:enabled-changed',
  MCP_ENABLED_CHANGED: 'mcp:enabled-changed',
  /** The agent layer's MCP server list moved (status flip, authorization
   *  phase, entry add/removal). No payload — a trigger for the MCP/tools
   *  panels to re-read over HTTP, so credentials never ride the broadcast. */
  MCP_STATUS_CHANGED: 'mcp:status-changed',
  /** The session's model/effort binding changed. Payload: { sessionId }. The
   *  WS bridge relays it so open panels re-resolve derived controls (effort
   *  slider) against the new route. */
  SESSION_META_CHANGED: 'session:meta-changed',
  /** A session joined the list / left it. Sourced from dsh's own lifecycle
   *  events (`session/created` / `session/disposed`, tapped at the host ctx in
   *  dsh/loop.ts) and named after the pair dsh's session controller derives
   *  from them for its list consumers (`api-session/added` /
   *  `api-session/removed`). Both carry NO sessionId: the WS bridge's
   *  per-client filter would drop another session's id, and every list consumer
   *  needs to re-read regardless. */
  SESSION_ADDED: 'session:added',
  SESSION_REMOVED: 'session:removed',
  /** config.json changed on disk (default-model switch, etc.) — system-wide,
   *  no sessionId. The WS bridge relays it; panels re-read derived state. */
  CONFIG_CHANGED: 'config:changed',
  /** A persona on disk was added, edited or removed — from a route, from an
   *  agent's tool call, or by hand outside the process. System-wide, no
   *  sessionId: every window renders the same list, and an out-of-process
   *  edit has no other notifier. */
  PERSONAS_CHANGED: 'personas:changed',
  /** A usage_log row was written (cc-switch `usage-log-recorded` parity). The
   *  WS bridge forwards it so the renderer invalidates usage queries. */
  USAGE_RECORDED: 'usage:recorded',
  /** The dsh permission default-preset changed — from the settings route or
   *  the dsh composer's /permissions. No payload. The WS bridge relays it so
   *  the open permissions panel refetches the mode snapshot by subscription
   *  instead of polling. */
  PERMISSION_MODE_CHANGED: 'permission:mode-changed',
  /** The TTS decoder install state moved — a download started or settled.
   *  Payload: { installing: boolean; ok?: boolean; error?: string }. The WS
   *  bridge relays it so the open TTS panel refreshes without polling. */
  TTS_DECODERS_CHANGED: 'tts:decoders-changed',
  /** The messaging gateway's state moved — an instance connected or dropped,
   *  a config binding was written (an unbound chat's first message creates and
   *  binds its session), or the log ring gained an entry. No payload: the
   *  panel re-reads the small status/config/log routes over HTTP by
   *  subscription, so nothing polls and no secret rides the broadcast. */
  GATEWAY_CHANGED: 'gateway:changed',
} as const
export type EventName = (typeof EVENTS)[keyof typeof EVENTS]

/** Single unified emit entry — every producer goes through here so the
 *  bus stays the only place that knows event-name strings. */
export function dispatch(event: string, payload?: unknown): void {
  bus.emit(event, payload)
}
