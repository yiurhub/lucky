/** Single import surface for the tool contract. Ported from the head of the
 *  former monolithic `tools.ts` to mirror Claude-Code's `src/Tool.ts`: the
 *  decorator-side `ToolMeta` render-hint side-table + the `defineTool`
 *  factory every tool folder builds its implementation with.
 *
 *  Note: `tools/meta.ts` exports its OWN `ToolMeta` (a schema-normalization
 *  shape `{name,description,schema}`) + `extractToolMeta`; the two are
 *  unrelated and must not be conflated. */
import type { z } from 'zod';

/** Call config a tool body receives: cancellation + the session it binds to.
 *  The dsh-side registration always passes `signal`; `sessionId` is present
 *  only when the caller has one bound. */
export interface ToolRunConfig {
  signal?: AbortSignal;
  configurable?: { sessionId?: string };
}

/** The implementation object a dsh tool plugin projects into `ctx.tools`:
 *  identity + the zod `schema` it converts to JSON Schema. */
export interface LuckyTool<S = any> {
  name: string;
  description: string;
  schema: S;
  invoke(args: any, config?: ToolRunConfig): Promise<unknown>;
}

/** Build a tool from its body + identity. Args are inferred from the zod
 *  schema, so a body reads typed fields without annotating them. */
export function defineTool<S extends z.ZodTypeAny>(
  fn: (args: z.infer<S>, config?: ToolRunConfig) => Promise<unknown>,
  opts: { name: string; description: string; schema: S }
): LuckyTool<S> {
  return { ...opts, invoke: fn };
}

export enum InteractiveType {
  Ask = 'ask',
  ToolApproval = 'tool_approval',
}

/** Per-tool rendering metadata consumed by the TUI and agent graph. */
export interface ToolMeta {
  /** Keys from tool args to extract as a display label. E.g. `["command"]` shows `● bash (npx tsc)`. */
  displayKeys: string[];
  /** Custom display-label extractor — wins over `displayKeys`. Used when
   *  the label needs to compose multiple fields (e.g. ask's first question
   *  text). Returning `""` falls back to `displayKeys`. */
  customLabel?: (args: any) => string;
  /** If true, render the tool result as a highlighted diff. Used by `write`. */
  showDiff?: boolean;
  /** Approval risk level. "high" triggers an explicit confirm prompt in interactive mode. */
  riskLevel?: 'low' | 'medium' | 'high';
  /** When set, the tool requires user interaction before completing. */
  interactive?: InteractiveType;
  /** If true, render actual execution time as a footer below the tool result.
   *  Measured by the adapter between tool_start and tool_end events. */
  timing?: boolean;
  /** True if the tool mutates a file (write/update/edit_persona). In
   *  `accept-edits` mode these are auto-approved; other tools still
   *  prompt. Tools declare this on themselves — no hardcoded name list. */
  mutates?: boolean;
  /** True if the tool is read-only (read/find/web_search/skill/ask).
   *  In `plan` mode the bound tool set is filtered to these. Tools
   *  declare this on themselves — no hardcoded name list. */
  readOnly?: boolean;
  /** Whether the approval dialog may offer "don't ask again" (persist-allow).
   *  Defaults to true when unset; a tool sets false to suppress that option —
   *  CC's `shouldShowAlwaysAllowOptions()` gate. */
  alwaysAllow?: boolean;
}

/** Runtime side-table of per-tool render hints, keyed by tool name. Populated
 *  by the `ToolMeta` decorator as each builtin tool module evaluates. */
export const toolMeta: Record<string, ToolMeta> = {};

/** Register `ToolMeta` onto a tool, auto-inserting into the `toolMeta` map.
 *  Same name as the interface (value/type namespaces); call as
 *  `defineTool(fn, opts, ToolMeta({...}))`. */
export const ToolMeta =
  (meta: ToolMeta) =>
  <T extends { name: string }>(tool: T): T => {
    toolMeta[tool.name] = meta;
    return tool;
  };

/** Inline label shown after a tool name (e.g. `bash (npx tsc)`), built from the
 *  tool's declared displayKeys and the call args. Shared by ToolCallCard and
 *  SubAgentCard so a nested tool call renders identically to a top-level one. */
export function toolDisplayLabel(name: string, args: any): string {
  const meta = toolMeta[name];
  if (meta?.customLabel) {
    try {
      const out = meta.customLabel(args ?? {});
      if (out) return out;
    } catch {
      /* fall through to displayKeys */
    }
  }
  const keys = meta?.displayKeys;
  if (!keys) return '';
  const a = (args ?? {}) as Record<string, unknown>;
  return keys
    .map((k) => String(a[k] ?? ''))
    .filter(Boolean)
    .join(' ');
}
