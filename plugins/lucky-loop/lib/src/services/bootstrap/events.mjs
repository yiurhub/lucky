import { EventEmitter } from "events";
//#region src/services/bootstrap/events.ts
/**
* Global EventEmitter extended with `onAny` so a single subscriber can
* observe every event. Named listeners run before `onAny` listeners;
* a throwing `onAny` listener is swallowed so it cannot break the bus.
*/
var BusWithAny = class extends EventEmitter {
	anyListeners = /* @__PURE__ */ new Set();
	emit(event, ...args) {
		const result = super.emit(event, ...args);
		const payload = args[0];
		for (const fn of this.anyListeners) try {
			fn(String(event), payload);
		} catch {}
		return result;
	}
	/** Subscribe to every event the bus fires. Returns the unsub fn. */
	onAny(fn) {
		this.anyListeners.add(fn);
		return () => {
			this.anyListeners.delete(fn);
		};
	}
	offAny(fn) {
		this.anyListeners.delete(fn);
	}
};
const bus = new BusWithAny();
bus.setMaxListeners(50);
const EVENTS = {
	CRON_RESULT: "cron:result",
	/** A cron job fired and its turn is starting. Payload:
	*  { sessionId, jobId, jobName, triggeredAt }. The WS bridge relays it so
	*  the agents window can render the cron-trigger artifact row. */
	CRON_TRIGGERED: "cron:triggered",
	/** A cron run produced a skill suggestion (aioncore SkillSuggestDetector
	*  parity — the agent wrote <workspace>/SKILL_SUGGEST.md). Payload:
	*  { sessionId, jobId, cron_job_id, name, description, skill_content }. */
	SKILL_SUGGEST: "skill:suggest",
	TASK_RESULT: "task:result",
	/** Background bash task finished (natural exit, killed, or spawn failure). */
	BG_TASK_DONE: "bg:task:done",
	/** Streaming data chunk from a running background bash task. */
	BG_TASK_OUTPUT: "bg:task:output",
	/** Background AGENT run (send_message / subagent run_in_background) settled.
	*  Payload: { id, agentName, sessionId, parentSessionId, result?, error? }.
	*  The result is also written back into `parentSessionId` as a system
	*  message; this event lets WS/TUI consumers surface completion live. */
	AGENT_DONE: "agent:done",
	/** CC AgentSummary parity — a background agent's periodic 3-5 word progress
	*  summary (forked every ~30s). Payload: { id, agentName, summary }. The
	*  TUI reads it off the registry poll; live2d via the WS bridge. */
	AGENT_PROGRESS: "agent:progress",
	/** A turn parked on a tool approval with no live chat stream to surface it
	*  through (subagent / cron / task / background). Payload:
	*  { sessionId, agentName, approvals }. TUI listens on the bus; live2d via
	*  the WS bridge. Resolving resumes the parked session with
	*  `resumeTurn(sessionId, verdict)` (inline driver). */
	APPROVAL_PENDING: "approval:pending",
	/** A parked approval/ask was settled from ANY channel (OS window, dsh
	*  inline card, timeout, supersede). Payload: { sessionId }. The WS bridge
	*  forwards it so a still-open OS approval/ask window for that session
	*  dismisses itself instead of accepting a second, stale verdict. */
	APPROVAL_SETTLED: "approval:settled",
	SKILL_INSTALL_PROGRESS: "skill:install:progress",
	/** LangGraph checkpoint was rewritten by the compactContext node.
	*  Payload: { sessionId, before, after, summary?, trigger: "auto"|"manual", focusTopic? }. */
	COMPACTION_DONE: "compaction:done",
	/** A tool's enabled state toggled from the settings UI. */
	TOOL_ENABLED_CHANGED: "tool:enabled-changed",
	SKILL_ENABLED_CHANGED: "skill:enabled-changed",
	MCP_ENABLED_CHANGED: "mcp:enabled-changed",
	/** A usage_log row was written (cc-switch `usage-log-recorded` parity). The
	*  WS bridge forwards it so the renderer invalidates usage queries. */
	USAGE_RECORDED: "usage:recorded"
};
/** Single unified emit entry — every producer goes through here so the
*  bus stays the only place that knows event-name strings. */
function dispatch(event, payload) {
	bus.emit(event, payload);
}
//#endregion
export { EVENTS, bus, dispatch };
