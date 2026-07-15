/** Memory provider hook firers — the integration point every lifecycle
 *  call site (graph nodes, session switch, bootstrap, etc.) routes through.
 *
 *  Mirrors hermes `agent/memory_manager.py`: one file per capability, kept
 *  out of the ABC surface so the provider contract stays minimal. ABCs
 *  declare the hooks (`on_turn_start`, `on_session_end`, …); this file
 *  exposes the matching `fireXxx` API in lucky's camelCase convention
 *  (lucky convention for cross-module callers; the ABC method names stay
 *  snake_case — that's the alignment, not the API). */

import type { BaseMessage } from "@langchain/core/messages";
import logger from "@/utils/logger.js";
import { getActiveProvider, type ProviderPrefetch, type ProviderKwargs } from "./provider.js";

/** Duck-typed kwargs — every hook call site passes a `{ sessionId, … }`
 *  literal. Mirrors the `ProviderKwargs` shape so providers ignore
 *  fields they don't care about. */
export type ProviderCallCtx = ProviderKwargs;

/** Lift a small `({sessionId, …})` literal into the full `ProviderKwargs`
 *  shape, dropping unset fields so providers never see `undefined`s they
 *  have to defend against. */
export const kwargsFrom = (ctx: { sessionId: string; userId?: string; taskContext?: { type: "task" | "cron"; taskId: string } }): ProviderCallCtx => ({
  sessionId: ctx.sessionId,
  ...(ctx.userId ? { userId: ctx.userId } : {}),
  ...(ctx.taskContext ? { taskContext: ctx.taskContext } : {}),
});

const hookLog = logger("provider-hooks");

const safe = async <T>(label: string, method: string, args: unknown[], returnOnError: T): Promise<T> => {
  const p = getActiveProvider() as any;
  if (!p) return returnOnError;
  const fn = p[method];
  if (typeof fn !== "function") return returnOnError;
  try { return (await fn.apply(p, args)) as T; }
  catch (e) { hookLog.warn({ hook: label, err: (e as Error).message }, "provider hook failed"); return returnOnError; }
};

export const fireTurnStart = (ctx: ProviderCallCtx, query?: string, turnNumber = 0) =>
  safe("on_turn_start", "on_turn_start", [turnNumber, query ?? "", ctx], undefined);

export const fireSessionEnd = (ctx: ProviderCallCtx, messages?: BaseMessage[]) =>
  safe("on_session_end", "on_session_end", [messages ?? [], ctx], undefined);

export const firePreCompress = (ctx: ProviderCallCtx, messages: BaseMessage[]) =>
  safe("on_pre_compress", "on_pre_compress", [messages, ctx], "");

export const fireMemoryWrite = (
  ctx: ProviderCallCtx,
  target: "memory" | "user",
  content: string,
  metadata?: Record<string, unknown>,
) => safe(
  "on_memory_write",
  "on_memory_write",
  metadata ? ["add", target, content, { ...ctx, metadata }] : ["add", target, content, ctx],
  undefined,
);

export const fireMemoryWriteAction = (
  ctx: ProviderCallCtx,
  action: "add" | "replace" | "remove",
  target: "memory" | "user",
  content: string,
  metadata?: Record<string, unknown>,
) => safe(
  "on_memory_write",
  "on_memory_write",
  metadata ? [action, target, content, { ...ctx, metadata }] : [action, target, content, ctx],
  undefined,
);

export const fireDelegation = (ctx: ProviderCallCtx, task: { type: string; taskId: string }) =>
  safe("on_delegation", "on_delegation", [JSON.stringify(task), "", { ...ctx, childSessionId: task.taskId }], undefined);

export async function firePrefetch(ctx: ProviderCallCtx, query: string): Promise<ProviderPrefetch> {
  const p = getActiveProvider();
  if (!p || !query) return {};
  try { return (await p.prefetch(query, ctx)) ?? {}; }
  catch (e) { hookLog.warn({ sessionId: ctx.sessionId, err: (e as Error).message }, "prefetch failed"); return {}; }
}

export const fireQueuePrefetch = (ctx: ProviderCallCtx, query: string) =>
  safe("queue_prefetch", "queue_prefetch", [query, ctx], undefined);

export const fireSyncTurn = (
  ctx: ProviderCallCtx,
  user: string,
  assistant: string,
  messages?: Array<Record<string, unknown>>,
) => safe(
  "sync_turn",
  "sync_turn",
  messages ? [user, assistant, { ...ctx, messages }] : [user, assistant, ctx],
  undefined,
);

export async function fireSystemPromptBlock(ctx: ProviderCallCtx): Promise<string> {
  const p = getActiveProvider();
  if (!p) return "";
  try { return (await p.system_prompt_block(ctx)) ?? ""; }
  catch (e) { hookLog.warn({ sessionId: ctx.sessionId, err: (e as Error).message }, "system_prompt_block failed"); return ""; }
}

export const fireSessionSwitch = (
  ctx: ProviderCallCtx,
  newSessionId: string,
  opts?: { parentSessionId?: string; reset?: boolean; rewound?: boolean },
) => safe("on_session_switch", "on_session_switch", [newSessionId, { ...ctx, ...(opts ?? {}) }], undefined);