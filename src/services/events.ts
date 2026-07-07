/**
 * Global EventEmitter extended with `onAny` so a single subscriber can
 * observe every event. Named listeners run before `onAny` listeners;
 * a throwing `onAny` listener is swallowed so it cannot break the bus.
 */
import { EventEmitter } from "events";

type AnyListener = (event: string, payload: unknown) => void;

class BusWithAny extends EventEmitter {
  private readonly anyListeners = new Set<AnyListener>();

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const result = super.emit(event, ...args);
    const payload = args[0];
    for (const fn of this.anyListeners) {
      try { fn(String(event), payload); }
      catch { /* a misbehaving listener must not break the rest */ }
    }
    return result;
  }

  /** Subscribe to every event the bus fires. Returns the unsub fn. */
  onAny(fn: AnyListener): () => void {
    this.anyListeners.add(fn);
    return () => { this.anyListeners.delete(fn); };
  }

  offAny(fn: AnyListener): void {
    this.anyListeners.delete(fn);
  }
}

export const bus = new BusWithAny();
bus.setMaxListeners(50);

export const EVENTS = {
  CRON_RESULT: "cron:result",
  TASK_RESULT: "task:result",
  /** Background bash task finished (natural exit, killed, or spawn failure). */
  BG_TASK_DONE: "bg:task:done",
  /** Streaming data chunk from a running background bash task. */
  BG_TASK_OUTPUT: "bg:task:output",
  /** Live stream chunk from a nested sub-agent (the `task` tool). Payload
   *  carries the parent session + a correlation id + the StreamChunk, so the
   *  TUI can render the sub-agent's thinking/tools/text inline under the
   *  tool card — mirrors the BG_TASK_OUTPUT pattern. */
  SUBAGENT_STREAM: "subagent:stream",
  SKILL_INSTALL_PROGRESS: "skill:install:progress",
  /** LangGraph checkpoint was rewritten by the compactContext node. */
  COMPACTION_DONE: "compaction:done",
  /** A tool's enabled state toggled from the settings UI. */
  TOOL_ENABLED_CHANGED: "tool:enabled-changed",
  SKILL_ENABLED_CHANGED: "skill:enabled-changed",
  MCP_ENABLED_CHANGED: "mcp:enabled-changed",
} as const;
export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** Single unified emit entry — every producer goes through here so the
 *  bus stays the only place that knows event-name strings. */
export function dispatch(event: string, payload?: unknown): void {
  bus.emit(event, payload);
}
