import "../../services/providers/providers.mjs";
//#region src/agents/runtime/effort.ts
/** Effort level - 1:1 with Claude Code's `utils/effort.ts` + `EffortIndicator.ts`
*  + the `cycleEffortLevel` from `ModelPicker.tsx`. Shared by the LLM factory
*  (resolution + provider param mapping) and the TUI (`/effort` command,
*  ModelPicker, StatusBar, spinner suffix, effort notification). Levels,
*  symbols, descriptions, the env-override precedence chain and the wrap-around
*  cycle are CC's; the ant-only numeric values are dropped (lucky has no ant
*  path), and the "(Opus 4.6 only)" qualifiers are dropped (lucky is
*  provider-agnostic, never references a specific model). The default level is
*  `max`. */
const EFFORT_LEVELS = [
	"low",
	"medium",
	"high",
	"max"
];
function isEffortLevel(v) {
	return EFFORT_LEVELS.includes(v);
}
/** CC `getEffortEnvOverride` verbatim (minus the ant numeric path): the env
*  var wins over the stored session value at resolution time. `auto`/`unset`
*  mean "suppress the effort param entirely" (null); an unset var is
*  undefined; anything else parses as a level. The CLAUDE_CODE_* name is
*  CC's public interface, kept verbatim so CC users' shells carry over. */
function getEffortEnvOverride() {
	const envOverride = process.env.CLAUDE_CODE_EFFORT_LEVEL;
	const norm = envOverride?.toLowerCase();
	if (norm === "auto" || norm === "unset") return null;
	if (envOverride && isEffortLevel(norm)) return norm;
}
/** Stored-level-only resolution (no env), for the ModelPicker row - CC's
*  picker shows the explicit value, env applies only at API resolution. */
function resolveEffort(stored) {
	if (stored && isEffortLevel(stored)) return stored;
	return "max";
}
/** CC `resolveAppliedEffort`: the level actually sent to the API, env first.
*  env `auto`/`unset` (null) suppresses the param entirely -> undefined. */
function resolveAppliedEffort(stored) {
	const env = getEffortEnvOverride();
	if (env === null) return void 0;
	return env ?? resolveEffort(stored);
}
/** OpenAI `reasoning_effort` accepts low/medium/high (no max) -> clamp max to
*  high. Ollama is openai-compat but does not honour the param, so the caller
*  gates on provider api. */
function effortToOpenAI(level) {
	return level === "max" ? "high" : level;
}
/** Anthropic extended-thinking `budget_tokens`. The caller caps this under the
*  model's maxTokens (thinking requires budget < max_tokens). */
function effortToAnthropicBudget(level) {
	switch (level) {
		case "low": return 1024;
		case "medium": return 4096;
		case "high": return 1e4;
		case "max": return 16e3;
	}
}
//#endregion
export { EFFORT_LEVELS, effortToAnthropicBudget, effortToOpenAI, getEffortEnvOverride, isEffortLevel, resolveAppliedEffort, resolveEffort };
