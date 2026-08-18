/**
 * Lucky-effort plugin — applies lucky's session-level reasoning effort to
 * DSH-NATIVE loop turns (the agent-loop path). Lucky-loop turns need nothing
 * here: QueryEngine applies effort in its own LLM factory (`factory/llm.ts`
 * — OpenAI `reasoning_effort` / Anthropic `thinking.budget_tokens`), and its
 * LangChain calls never traverse the dsh LLM pipeline, so there is no double
 * application.
 *
 * Mount: the `agent/request` waterfall (dsh-agent), which replaces the frozen
 * `LlmCallConfig` per model call. Effort is a request parameter, not prompt
 * text, so the prompt seam is deliberately unused (per upstream
 * `dsh-llm/lib/types/call-config`: "Provider routing, model, reasoning
 * effort, and sampling values are request-header state … request waterfalls
 * replace them").
 *
 * Resolution mirrors lucky's chain (env `CLAUDE_CODE_EFFORT_LEVEL` → stored
 * session value), but only engages when the choice is EXPLICIT — a foreign
 * dsh agent with no lucky session keeps the model's own default effort. The
 * candidate id is validated through `ctx.llm.prepareCall` (a standalone
 * query, never a dispatch): an unsupported id falls back to `max→high`
 * clamping (same clamp lucky's OpenAI mapping applies) and then to the dsh
 * default, because `resolveCallFor` throws `UNSUPPORTED_REASONING_EFFORT`
 * on unknown ids.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type { LlmCallConfig } from "@deepseek-ai/dsh-llm";
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import { getEffortEnvOverride, type EffortLevel } from "../../../src/agents/runtime/effort.js";
import { getSession } from "../../../src/services/session/config.js";
import logger from "../../../src/utils/logger.js";

const log = logger("lucky-effort-plugin");

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = "@lucky/dsh-effort";

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ["llm"] as const;

/** Plugin configuration schema (no options — the lucky session store drives it). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Candidate ids per lucky level, most-preferred first — `max` clamps down
 *  to `high` when the model has no `max` id (lucky's OpenAI mapping clamp). */
const CANDIDATES: Record<EffortLevel, string[]> = {
  low: ["low"],
  medium: ["medium"],
  high: ["high"],
  max: ["max", "high"],
};

/** Explicit effort for a dsh agent's lucky session, if any. `undefined` when
 *  the choice is not explicit (no lucky session / stored "auto" / no env) —
 *  the dsh model default stays authoritative for foreign agents. */
async function explicitEffort(sid: string): Promise<EffortLevel | undefined> {
  const env = getEffortEnvOverride();
  if (env !== undefined) return env ?? undefined; // env auto/unset suppresses
  const session = await getSession(sid).catch(() => null);
  const stored = session?.config?.effort;
  if (stored && stored !== "auto") return stored as EffortLevel;
  return undefined;
}

/** First candidate id the model accepts, validated via a standalone
 *  prepareCall (no dispatch). `undefined` = keep the dsh default. */
async function supportedEffort(ctx: Context, config: LlmCallConfig, level: EffortLevel): Promise<string | undefined> {
  for (const id of CANDIDATES[level]) {
    try {
      const prepared = await ctx.llm.prepareCall({ ...config, reasoningEffort: ReasoningEffortId(id) });
      return prepared.config.reasoningEffort === undefined ? id : prepared.config.reasoningEffort;
    } catch (e: any) {
      if (/UNSUPPORTED_REASONING_EFFORT/.test(String(e?.code ?? e?.message))) continue;
      log.warn({ err: e?.message, id }, "effort validation failed — keeping dsh default");
      return undefined;
    }
  }
  return undefined;
}

/**
 * Plugin apply function — called by dsh when the bundle loads. Replaces the
 * call config on the agent/request waterfall with lucky's explicit effort.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    return ctx.on("agent/request", async (payload, next) => {
      const config = await next();
      const level = await explicitEffort(payload.agent.id as string);
      if (!level) return config;
      const effort = await supportedEffort(ctx, config, level);
      return effort === undefined ? config : { ...config, reasoningEffort: ReasoningEffortId(effort) };
    });
  }, "lucky-effort.apply()");
}
