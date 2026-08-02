import type { LocalJSXContext } from "./registry.js";
import {
  EFFORT_HELP,
  AUTO_EFFORT,
  isEffortLevel,
  getEffortDescription,
  getDisplayedEffortLevel,
  getEffortEnvOverride,
} from "@/agents/runtime/effort.js";
import { bumpUsage } from "@/tui/stores/usage-store.js";
import { setStoredEffort } from "@/tui/stores/effort-store.js";

/** Read the stored effort choice for a session ("auto" or a level; default max). */
async function storedEffort(sessionId: string): Promise<string> {
  const { getSession } = await import("@/services/session/sessions.js");
  const s = await getSession(sessionId);
  return s?.config.effort || "max";
}

/** `/effort` - 1:1 with Claude Code's `commands/effort/effort.tsx`: text-driven
 *  only (`low|medium|high|max|auto|current|status|help`), applies and confirms
 *  with CC's exact strings. No-arg / `current` / `status` shows the current
 *  level (CC `ShowCurrentEffort`); the interactive `←/→` cycling lives in the
 *  ModelPicker (CC `ModelPicker` effort row), not here. `auto`/`unset` clear
 *  the override (-> default max). `CLAUDE_CODE_EFFORT_LEVEL` env wins over the
 *  stored value and is flagged when it conflicts (CC `setEffortValue` /
 *  `unsetEffortLevel` env branches; lucky always persists, so the
 *  "session-only" message never applies). */
export const call = async (args: string, context: LocalJSXContext) => {
  const raw = args.trim();
  const a = raw.toLowerCase();

  if (a === "help" || a === "-h" || a === "--help") {
    return { type: "text", value: EFFORT_HELP };
  }

  // No-arg / current / status -> show current (CC `ShowCurrentEffort`). Env
  // `auto`/`unset` (null) reads as no override, like an unset stored value.
  if (!a || a === "current" || a === "status") {
    const stored = await storedEffort(context.sessionId);
    const env = getEffortEnvOverride();
    const effective = env === null ? undefined : env ?? (isEffortLevel(stored) ? stored : undefined);
    if (effective === undefined) {
      const level = getDisplayedEffortLevel(stored);
      return { type: "text", value: `Effort level: auto (currently ${level})` };
    }
    return { type: "text", value: `Current effort level: ${effective} (${getEffortDescription(effective)})` };
  }

  const sid = context.sessionId;

  if (a === AUTO_EFFORT || a === "unset") {
    const { setSessionEffort } = await import("@/services/session/config.js");
    await setSessionEffort(sid, AUTO_EFFORT);
    setStoredEffort(AUTO_EFFORT);
    bumpUsage();
    // Only warn when env pins a specific level that keeps overriding;
    // env=auto/unset matches what /effort auto asks for.
    const env = getEffortEnvOverride();
    if (env !== undefined && env !== null) {
      return { type: "text", value: `Cleared effort from settings, but CLAUDE_CODE_EFFORT_LEVEL=${process.env.CLAUDE_CODE_EFFORT_LEVEL} still controls this session` };
    }
    return { type: "text", value: "Effort level set to auto" };
  }

  if (!isEffortLevel(a)) {
    return { type: "text", value: `Invalid argument: ${raw}. Valid options are: low, medium, high, max, auto` };
  }

  const { setSessionEffort } = await import("@/services/session/config.js");
  await setSessionEffort(sid, a);
  setStoredEffort(a);
  bumpUsage();
  const env = getEffortEnvOverride();
  if (env !== undefined && env !== a) {
    return { type: "text", value: `CLAUDE_CODE_EFFORT_LEVEL=${process.env.CLAUDE_CODE_EFFORT_LEVEL} overrides this session — clear it and ${a} takes over` };
  }
  return { type: "text", value: `Set effort level to ${a}: ${getEffortDescription(a)}` };
};
