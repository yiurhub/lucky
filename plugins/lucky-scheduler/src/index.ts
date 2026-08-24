/**
 * Lucky-scheduler plugin — the cron/task delivery bridge (cookbook
 * "Scheduled tasks" row). Lucky's scheduler keeps owning timers, locking,
 * and history; when a job fires, lucky resolves the target session's live
 * dsh agent through this plugin's `luckyScheduler` service and hands over:
 *
 *  - idle path → `agent.followup(message)` — a queued follow-up turn whose
 *    source carries `{ kind: "cron" }`, so transcript consumers can render it;
 *  - busy path → `agent.inject(message)` — context for the next pre-step
 *    without waking or interrupting the running turn.
 *
 * Message construction uses `createUserMessage` with the merge-extensible
 * `cron` MessageSource kind declared here — upstream `dsh-schedule` stamps
 * `{ kind: "plugin", plugin: "schedule" }`; lucky keeps its own durable
 * vocabulary because its scheduler predates the seam.
 */

import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type UserMessage } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    /** A lucky cron/task fire delivered into an agent's inbox. */
    cron: { kind: "cron"; jobId: string };
  }
}

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = "@lucky/dsh-scheduler";

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ["agents"] as const;

/** Plugin configuration schema (no options — lucky's scheduler drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Delivery result: which path took the message. */
export type DeliverResult = "followup" | "inject" | "no-agent";

/** Scheduler bridge service — lucky's fire path resolves this via
 *  `ctx.get("luckyScheduler")` on every trigger. */
class LuckySchedulerBridge extends Service {
  constructor(ctx: Context) {
    super(ctx, "luckyScheduler");
  }

  /** Deliver one fired job prompt to the session's live dsh agent: followup
   *  when idle (opens its own turn), inject while busy (rides the next
   *  pre-step without interrupting). Returns the path taken. */
  deliver(sessionId: string, jobId: string, prompt: string): DeliverResult {
    const agent: Agent | undefined = this.ctx.agents.get(
      // SessionId is a compile-time brand; runtime ids are plain strings.
      sessionId as never,
    );
    if (!agent) return "no-agent";
    const message: UserMessage = createUserMessage({
      content: [{ type: "text", text: prompt }],
      source: { kind: "cron", jobId },
    });
    if (agent.status === "running") {
      agent.inject(message);
      return "inject";
    }
    agent.followup(message);
    return "followup";
  }
}

/**
 * Plugin apply function — publishes the bridge service on the dsh tree.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    new LuckySchedulerBridge(ctx);
    // Service disposal unwinds the bridge registration with the fiber.
    return () => {};
  }, "lucky-scheduler.apply()");
}
