import { getEffectiveProviders } from '@/services/providers/providers.js';

/** Effort level - 1:1 with Claude Code's `utils/effort.ts` + `EffortIndicator.ts`
 *  + the `cycleEffortLevel` from `ModelPicker.tsx`. Shared by the LLM factory
 *  (resolution + provider param mapping) and the TUI (`/effort` command,
 *  ModelPicker, StatusBar, spinner suffix, effort notification). Levels,
 *  symbols, descriptions, the env-override precedence chain and the wrap-around
 *  cycle are CC's; the ant-only numeric values are dropped (lucky has no ant
 *  path), and the "(Opus 4.6 only)" qualifiers are dropped (lucky is
 *  provider-agnostic, never references a specific model). The default level is
 *  `max`. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** "auto" = follow the default (max); stored on the session as "auto". */
export const AUTO_EFFORT = 'auto';
export type EffortChoice = EffortLevel | typeof AUTO_EFFORT;
export const DEFAULT_EFFORT: EffortLevel = 'max';

/** CC `constants/figures.ts` EFFORT_* glyphs - ○ ◐ ● ◉. */
export const EFFORT_SYMBOLS: Record<EffortLevel, string> = {
  low: '○',
  medium: '◐',
  high: '●',
  max: '◉',
};

/** CC `getEffortLevelDescription` long forms - used in the `/effort` set /
 *  current messages (the help text below uses CC's short forms verbatim). */
export const EFFORT_DESCRIPTIONS: Record<EffortLevel, string> = {
  low: 'Quick, straightforward implementation with minimal overhead',
  medium: 'Balanced approach with standard implementation and testing',
  high: 'Comprehensive implementation with extensive testing and documentation',
  max: 'Maximum capability with deepest reasoning',
};

export const EFFORT_HELP = `Usage: /effort [low|medium|high|max|auto]

Effort levels:
- low: Quick, straightforward implementation
- medium: Balanced approach with standard testing
- high: Comprehensive implementation with extensive testing
- max: Maximum capability with deepest reasoning
- auto: Use the default effort level for your model`;

export function isEffortLevel(v: string): v is EffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(v);
}

/** CC `EffortIndicator.effortLevelToSymbol` - defensive high fallback. */
export function effortLevelToSymbol(level: EffortLevel): string {
  return EFFORT_SYMBOLS[level] ?? EFFORT_SYMBOLS.high;
}

/** CC `getEffortValueDescription`. */
export function getEffortDescription(choice: EffortChoice): string {
  if (choice === AUTO_EFFORT) return 'Use the default effort level for your model';
  return EFFORT_DESCRIPTIONS[choice] ?? EFFORT_DESCRIPTIONS.high;
}

/** CC `getEffortEnvOverride` verbatim (minus the ant numeric path): the env
 *  var wins over the stored session value at resolution time. `auto`/`unset`
 *  mean "suppress the effort param entirely" (null); an unset var is
 *  undefined; anything else parses as a level. The CLAUDE_CODE_* name is
 *  CC's public interface, kept verbatim so CC users' shells carry over. */
export function getEffortEnvOverride(): EffortLevel | null | undefined {
  const envOverride = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  const norm = envOverride?.toLowerCase();
  if (norm === 'auto' || norm === 'unset') return null;
  if (envOverride && isEffortLevel(norm!)) return norm!;
  return undefined;
}

/** Displayed level for the stored session value: env override → stored
 *  level → default (max). No env suppression here - "auto" follows the
 *  default. Used by the StatusBar, the command and the notification. */
export function getDisplayedEffortLevel(stored: string | undefined): EffortLevel {
  return resolveAppliedEffort(stored) ?? DEFAULT_EFFORT;
}

/** Stored-level-only resolution (no env), for the ModelPicker row - CC's
 *  picker shows the explicit value, env applies only at API resolution. */
export function resolveEffort(stored: string | undefined): EffortLevel {
  if (stored && isEffortLevel(stored)) return stored;
  return DEFAULT_EFFORT;
}

/** CC `resolveAppliedEffort`: the level actually sent to the API, env first.
 *  env `auto`/`unset` (null) suppresses the param entirely -> undefined. */
export function resolveAppliedEffort(stored: string | undefined): EffortLevel | undefined {
  const env = getEffortEnvOverride();
  if (env === null) return undefined;
  return env ?? resolveEffort(stored);
}

/** CC `getEffortSuffix`: " with {level} effort", empty when nothing is
 *  applied (env unset/auto suppresses). Appended to the spinner thinking
 *  text and the logo model name. */
export function getEffortSuffix(stored: string | undefined): string {
  const resolved = resolveAppliedEffort(stored);
  if (resolved === undefined) return '';
  return ` with ${resolved} effort`;
}

/** CC `modelSupportsEffort`: support defaults to true (`ModelSchema.effort`
 *  default) — the providers.json store bypasses zod on read, so `undefined`
 *  means "declared support", only an explicit `false` opts a model out (it
 *  rejects the reasoning param and would 400). The env var force-enables
 *  support regardless of the flag (CC `utils/effort.ts`). */
export function modelSupportsEffort(modelId: string | undefined): boolean {
  const always = process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT;
  if (always && ['1', 'true', 'yes', 'on'].includes(always.toLowerCase().trim())) return true;
  if (!modelId) return false;
  const [pname, ...rest] = modelId.split('/');
  const mid = rest.join('/');
  const p = getEffectiveProviders()[pname];
  const m = p?.models?.find((x) => x.id === mid);
  return m !== undefined && m.effort !== false;
}

/** CC `EffortIndicator.getEffortNotificationText`: the "◉ max · /effort"
 *  banner text shown for 12s on startup and on change, undefined when the
 *  session model doesn't support effort (the value is display-only then). */
export function getEffortNotificationText(stored: string | undefined, modelId: string | undefined): string | undefined {
  if (!modelSupportsEffort(modelId)) return undefined;
  const level = getDisplayedEffortLevel(stored);
  return `${effortLevelToSymbol(level)} ${level} · /effort`;
}

/** CC `ModelPicker.cycleEffortLevel` - wraps low -> medium -> high -> max.
 *  `includeMax` is dropped: lucky has no Opus-4.6-only restriction, so max is
 *  always in the cycle. */
export function cycleEffortLevel(current: EffortLevel, direction: 'left' | 'right'): EffortLevel {
  const levels = EFFORT_LEVELS as readonly EffortLevel[];
  const idx = levels.indexOf(current);
  const i = idx !== -1 ? idx : levels.indexOf('high');
  if (direction === 'right') return levels[(i + 1) % levels.length]!;
  return levels[(i - 1 + levels.length) % levels.length]!;
}

/** OpenAI `reasoning_effort` accepts low/medium/high (no max) -> clamp max to
 *  high. Ollama is openai-compat but does not honour the param, so the caller
 *  gates on provider api. */
export function effortToOpenAI(level: EffortLevel): 'low' | 'medium' | 'high' {
  return level === 'max' ? 'high' : level;
}

/** Anthropic extended-thinking `budget_tokens`. The caller caps this under the
 *  model's maxTokens (thinking requires budget < max_tokens). */
export function effortToAnthropicBudget(level: EffortLevel): number {
  switch (level) {
    case 'low':
      return 1024;
    case 'medium':
      return 4096;
    case 'high':
      return 10000;
    case 'max':
      return 16000;
  }
}
