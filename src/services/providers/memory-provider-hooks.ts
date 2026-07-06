/** Provider hook wiring — single integration point.
 *
 *  Every call site in the agent / bootstrap that should fire a
 *  Provider hook goes through this module. The `safe*` variants
 *  swallow errors so a misbehaving provider never breaks the agent
 *  — Provider failures are best-effort amplification, never load-
 *  bearing. */

import type { BaseMessage } from "@langchain/core/messages";
import { getActiveProvider, type ProviderContext, type ProviderPrefetch } from "./memory-provider.js";
import logger from "@/utils/logger.js";

const log = logger("provider-hooks");

type Hook = (this: { [k: string]: any }, ctx: ProviderContext, ...rest: any[]) => Promise<unknown>;

const safe = async (label: string, hookName: string, ctx: ProviderContext, ...args: unknown[]) => {
  const p = getActiveProvider() as any;
  if (!p) return;
  const fn = p[hookName] as Hook | undefined;
  if (!fn) return;
  try { await fn.call(p, ctx, ...args); }
  catch (e) { log.warn({ hook: label, sessionId: ctx.sessionId, err: (e as Error).message }, "provider hook failed"); }
};

export const fireTurnStart = (ctx: ProviderContext) => safe("on_turn_start", "on_turn_start", ctx);
export const fireSessionEnd = (ctx: ProviderContext, messages?: BaseMessage[]) => safe("on_session_end", "on_session_end", ctx, messages);
export const firePreCompress = (ctx: ProviderContext, currentTokens: number, window: number, older?: BaseMessage[]) => safe("on_pre_compress", "on_pre_compress", ctx, currentTokens, window, older);
export const fireMemoryWrite = (ctx: ProviderContext, target: "memory" | "user", content: string) => safe("on_memory_write", "on_memory_write", ctx, target, content);
export const fireDelegation = (ctx: ProviderContext, task: { type: string; taskId: string }) => safe("on_delegation", "on_delegation", ctx, task);

/** Sync (request-path) prefetch. Errors degrade silently — the
 *  agent must always be able to run even if the provider is down. */
export async function firePrefetch(ctx: ProviderContext, query: string): Promise<ProviderPrefetch> {
  const p = getActiveProvider();
  if (!p || !query) return {};
  try { return await p.prefetch(ctx, query); }
  catch (e) { log.warn({ sessionId: ctx.sessionId, err: (e as Error).message }, "prefetch failed"); return {}; }
}

/** Async preheat — fire and forget. */
export const fireQueuePrefetch = (ctx: ProviderContext, query: string) => safe("queue_prefetch", "queue_prefetch", ctx, query);

/** Sync_turn — called after the assistant message is committed. */
export const fireSyncTurn = (ctx: ProviderContext, user: string, assistant: string) => safe("sync_turn", "sync_turn", ctx, user, assistant);

/** Static block injected into the system prompt at build time. */
export async function fireSystemPromptBlock(ctx: ProviderContext): Promise<string> {
  const p = getActiveProvider();
  if (!p) return "";
  try { return await p.system_prompt_block(ctx); }
  catch (e) { log.warn({ sessionId: ctx.sessionId, err: (e as Error).message }, "system_prompt_block failed"); return ""; }
}