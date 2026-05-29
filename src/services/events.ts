/**
 * Minimal global EventEmitter for cross-module notifications.
 * Used by cron/task triggers to push results into active TUI sessions.
 */
import { EventEmitter } from "events";

export const bus = new EventEmitter();
bus.setMaxListeners(50);

export const EVENTS = {
  CRON_RESULT: "cron:result",
  TASK_RESULT: "task:result",
} as const;
