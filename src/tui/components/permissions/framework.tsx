import type React from "react";
import { useInput, type Key } from "ink";

import { resolveColor } from "@/tui/components/design-system/ink.js";

/**
 * Compat barrel for the verbatim CC permission components. CC imports its
 * framework deps from many paths (`bun:bundle`, `chalk`, `../../state/AppState`,
 * `../../services/analytics/…`, `../../keybindings/…`, `../../utils/env`, …).
 * lucky has none of those subsystems, so each is reimplemented here as the
 * thinnest shim that satisfies the contract the verbatim `.tsx` bodies exercise,
 * mirroring what `cc/ink.tsx` does for the StructuredDiff renderer.
 *
 * Components live verbatim (React-Compiler `_c` / `$[i]` output intact); only
 * their framework imports are redirected here via import-specifier rewrites.
 */

/** CC `bun:bundle` feature flags. lucky has no bundler feature gate, so every
 *  flag resolves `false` — the feature-gated branches (classifier shimmer,
 *  review-artifact, workflow, monitor) stay dead at runtime yet still
 *  type-check. */
export function feature(_name: string): boolean {
  return false;
}

/** CC analytics + environment shims — all no-ops. lucky runs no telemetry
 *  pipeline; `logEvent` / `logUnaryEvent` / `usePermissionRequestLogging`
 *  record nothing and the verbatim bodies call them only for side effects. */
export const env = { platform: process.platform };
export function getHostPlatformForAnalytics(): string {
  return process.platform;
}
export function getOriginalCwd(): string {
  return process.cwd();
}
export function sanitizeToolNameForAnalytics(name: string): string {
  return name;
}

/** CC gate for the "Yes, and don't ask again …" option. The interrupt payload
 *  already carries a per-approval `canAlwaysAllow`; the dispatcher honours it,
 *  and this global default mirrors CC's enabled-by-default. */
export function shouldShowAlwaysAllowOptions(): boolean {
  return true;
}

/** CC `stringUtils.truncateToLines` — keep the first N lines, ellipsise the
 *  rest. Used by `FallbackPermissionRequest` to clip the tool description. */
export function truncateToLines(text: string, maxLines: number): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return text;
  return `${lines.slice(0, maxLines).join("\n")}…`;
}

export function logEvent(_name: string, _props: unknown): void {
  /* no-op */
}
export function logUnaryEvent(_event: unknown): void {
  /* no-op */
}
export function logUnaryPermissionEvent(): void {
  /* no-op */
}

/** CC `permissionRuleParser.permissionRuleValueToString` — the reason-explanation
 *  component uses it to render a rule's value; lucky carries only a reason
 *  string in the interrupt payload (never a parsed rule), so the branch that
 *  reaches this never fires — identity keeps the verbatim body type-checking. */
export function permissionRuleValueToString(value: unknown): string {
  return String(value);
}

/** CC `utils/ink.toInkColor` — resolve a colour token to a concrete value.
 *  Used by `WorkerBadge` for its badge colour. */
export function toInkColor(color: string | undefined): string | undefined {
  return resolveColor(color);
}

/** CC `constants/figures.BLACK_CIRCLE` — the worker-badge bullet glyph. */
export const BLACK_CIRCLE = "●";

/** CC `chalk`. The verbatim reason strings call `chalk.bold` / `chalk.dim`; lucky
 *  colours via ink `<Text>` props instead, so an identity Proxy keeps the strings
 *  ANSI-free and `Ansi` renders them raw. */
export const chalk: Record<string, (s: string) => string> = new Proxy(
  {} as Record<string, (s: string) => string>,
  {
    get: () => (s: string) => s,
  },
);

/** CC global keybinding registry. lucky has no keymap-config subsystem, so the
 *  action→keystroke table is hardcoded to the actions the verbatim permission
 *  bodies register — `tabs:next`/`tabs:previous` for cross-question navigation
 *  in the ask picker. Each hook wires a stock ink `useInput` that matches the
 *  registered actions against the table and fires the handler: the real
 *  behaviour CC gets from its KeybindingContext + resolver, minus the
 *  chord/keymap-config machinery lucky doesn't carry. */
export type KeybindingAction = string;

/** Mirrors CC `keybindings/defaultBindings.ts` 'Tabs' context: `tab`/`right`
 *  -> tabs:next, `shift+tab`/`left` -> tabs:previous. Lucky has no keymap
 *  resolver / context-priority, so this is a flat `useInput` match. */
const ACTION_KEYS: Record<string, (input: string, key: Key) => boolean> = {
  "tabs:next": (_input, key) => (!!key.tab && !key.shift) || !!key.rightArrow,
  "tabs:previous": (_input, key) =>
    (!!key.tab && !!key.shift) || !!key.leftArrow,
};

export function useKeybindings(
  handlers: Record<string, () => void>,
  opts?: { context?: string; isActive?: boolean },
): void {
  useInput(
    (input, key) => {
      for (const [action, fn] of Object.entries(handlers)) {
        const matches = ACTION_KEYS[action];
        if (matches && matches(input, key)) {
          fn();
          return;
        }
      }
    },
    { isActive: opts?.isActive ?? true },
  );
}

export function useKeybinding(
  action: string,
  fn: () => void,
  opts?: { context?: string; isActive?: boolean },
): void {
  useKeybindings({ [action]: fn }, opts);
}

/** CC zustand app-state store. The permission components touch it only for
 *  analytics bookkeeping (escape / permission-prompt counts) and to read the
 *  permission mode — neither surfaced by lucky. Setters swallow updates;
 *  readers return `undefined` so `=== "auto"` branches stay inert.
 *
 *  Generic over the selector (like CC's) so the compiler-generated `_temp(s)`
 *  selectors in the verbatim bodies type-check without a param annotation
 *  fight, and the setter takes `any` (bivariant) so the `_temp(prev)` updaters
 *  — hoisted, not contextually typed — are assignable. */
export function useSetAppState(): (updater: (prev: any) => any) => void {
  return () => {
    /* no-op */
  };
}
export function useAppState<T, U>(_selector: (state: T) => U): U {
  return undefined as unknown as U;
}

/** CC desktop-notification hook — lucky is a TUI; the timeout notify is a
 *  no-op. */
export function useNotifyAfterTimeout(_message: string, _type: string): void {
  /* no-op */
}

/** CC `hooks.usePermissionRequestLogging` — records analytics for a permission
 *  prompt. No telemetry here; the hook body (and its ant-only Bash classifier
 *  branch) collapses to a no-op. */
export function usePermissionRequestLogging(
  _toolUseConfirm: unknown,
  _unaryEvent: unknown,
): void {
  /* no-op */
}

export type CompletionType = string;
export type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS = string;
export type UnaryEvent = {
  completion_type: CompletionType;
  language_name: string | Promise<string>;
};

/** CC `utils/theme.Theme` token keys. `keyof Theme` is the `color` prop type on
 *  the verbatim `<PermissionDialog>` / `<PermissionRequestTitle>`; resolution to
 *  concrete RGB happens in `cc/theme.ts` (read by `cc/ink.tsx`). Declared as a
 *  finite literal-key shape so `keyof Theme` is a string union, not the
 *  `string | number` a `Record<string, string>` would yield (which ink's
 *  `Text.color` rejects). */
export type Theme = {
  permission: string;
  permissionShimmer: string;
  planMode: string;
  warning: string;
  warningShimmer: string;
  error: string;
  success: string;
  suggestion: string;
  remember: string;
  claude: string;
  claudeShimmer: string;
  autoAccept: string;
  merged: string;
  subtle: string;
  inactive: string;
  inactiveShimmer: string;
  promptBorder: string;
  bashBorder: string;
  background: string;
  inverseText: string;
  text: string;
  info: string;
  primary: string;
  diffAdded: string;
  diffRemoved: string;
  diffAddedDimmed: string;
  diffRemovedDimmed: string;
  diffAddedWord: string;
  diffRemovedWord: string;
};

/** CC `PermissionResult.PermissionDecision` / `PermissionDecisionReason`. The
 *  interrupt payload carries a plain `reason` string, never a full
 *  `PermissionDecision`, so `permissionResult` is `undefined` at the adapter and
 *  `PermissionRuleExplanation` renders nothing. The loose shapes keep the
 *  verbatim bodies type-checking. */
export type PermissionDecisionReason = { type: string; [key: string]: any };
export type PermissionDecision = {
  behavior?: string;
  decisionReason?: PermissionDecisionReason;
} & Record<string, unknown>;

/** CC `PermissionUpdate` — the verdict objects the verbatim components build
 *  (`{type:"addRules", rules, behavior, destination}`) and pass to
 *  `toolUseConfirm.onAllow`. The adapter translates them into lucky's
 *  `InterruptResolve` shape C. */
export type PermissionUpdate = {
  type: string;
  rules?: unknown[];
  behavior?: string;
  destination?: string;
};

/** CC `Tool` model. lucky has no `Tool` class instances — the adapter
 *  synthesises a fake tool from the interrupt payload exposing the members the
 *  verbatim bodies read (`name`, `isMcp`, `userFacingName`,
 *  `renderToolUseMessage`). */
export type AnyObject = Record<string, unknown>;
export type Tool<Input extends AnyObject = AnyObject> = {
  name: string;
  isMcp?: boolean;
  userFacingName(input: Input): string;
  renderToolUseMessage(
    input: Input,
    opts?: { theme?: unknown; verbose?: boolean },
  ): React.ReactNode;
};
export type ToolUseContext = Record<string, unknown>;
export type AssistantMessage = { message: { id: string } };
export type ContentBlockParam = Record<string, unknown>;

export type Question = {
  question: string;
  header: string;
  options: Array<{ label: string; description?: string; preview?: string }>;
  multiSelect: boolean;
};
