/**
 * Global EventEmitter for cross-module notifications. Adds `onAny` so a
 * single subscriber (e.g. the live2d SSE bridge) can observe every event
 * the bus fires without having to enumerate `EVENTS.*` or patch every
 * emit site. `onAny` listeners are called AFTER the regular named
 * listeners, so order is preserved for code that subscribes to a
 * specific event by name.
 */
import { EventEmitter } from "events";

type AnyListener = (event: string, payload: unknown) => void;

class BusWithAny extends EventEmitter {
  private readonly anyListeners = new Set<AnyListener>();

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const result = super.emit(event, ...args);
    // Only the first positional arg is treated as the payload — every
    // emit in this codebase passes a single value (string or object).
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
  /** Emitted when a background bash task (started via `run_in_background: true`)
   *  finishes — either naturally, killed via `bash_status`, or failed to spawn.
   *  Payload: { sessionId, id, result: ShellResult }. Consumed by the live2d
   *  frontend / WS bridge to surface task completion without polling. */
  BG_TASK_DONE: "bg:task:done",
  /** Streaming chunk from a background bash task. Fires for every data
   *  event the child emits (after cap retention, but BEFORE decoding so
   *  consumers see the raw bytes). Payload: { sessionId, id, stream,
   *  data: string, bytesSeen }. Subscribers (WS bridge / live2d) surface
   *  this as the task's live stdout / stderr. */
  BG_TASK_OUTPUT: "bg:task:output",
  SKILL_INSTALL_PROGRESS: "skill:install:progress",
  // Emitted by the agent's compactContext node when it rewrites the
  // LangGraph checkpoint; consumed by the live2d frontend to refresh
  // per-session usage displays (the cumulative counters don't
  // change, but the per-message ring + tip should re-render).
  COMPACTION_DONE: "compaction:done",
  // Emitted whenever a tool / skill / MCP server's enabled state
  // changes (settings UI toggle). Payload: { name, enabled } for
  // tools + skills, { id, enabled } for MCP. Subscribers refresh
  // from this signal — they do NOT poll.
  TOOL_ENABLED_CHANGED: "tool:enabled-changed",
  SKILL_ENABLED_CHANGED: "skill:enabled-changed",
  MCP_ENABLED_CHANGED: "mcp:enabled-changed",
} as const;
export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** Single unified emit entry. All event producers in the backend go
 *  through here — not `bus.emit` directly — so the bus remains the
 *  only place that knows about event name strings, and so we can add
 *  cross-cutting concerns (logging, rate limiting, dedupe) in one spot
 *  without touching every call site. */
export function dispatch(event: string, payload?: unknown): void {
  bus.emit(event, payload);
}