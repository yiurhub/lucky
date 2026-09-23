/** The tool contract, in one place: the `defineTool` factory a tool body is
 *  built with and the `ToolMeta` render-hint side-table read when the tool is
 *  projected onto a dsh tool definition. Consumed as `@lucky/tools` by the
 *  backend, the desktop renderer and the dsh tool plugins alike — the contract
 *  has one owner, so a tool declared anywhere reads the same.
 *
 *  The wrapper is thin on purpose: a declaration carries dsh's own parameter
 *  schema verbatim, so the dsh side hands it to dsh's `defineTool` untouched
 *  and this layer owns only identity, the render hints and the body. */
import type { InferArgs, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'

/** Call config a tool body receives: cancellation + the session it binds to.
 *  The dsh-side registration always passes `signal`; `sessionId` is present
 *  only when the caller has one bound. */
export interface ToolRunConfig {
  signal?: AbortSignal
  configurable?: { sessionId?: string }
}

/** The implementation object a dsh tool plugin projects into `ctx.tools`:
 *  identity, the parameters in dsh's DSL, and the body. */
export interface LuckyTool<P extends ParameterSchemaSpec = ParameterSchemaSpec> {
  name: string
  description: string
  /** The tool's parameters — dsh's `ParameterSchemaSpec`, written by the
   *  declaration and passed through to `defineTool` unchanged. */
  parameters: P
  invoke(args: InferArgs<P>, config?: ToolRunConfig): Promise<unknown>
}

/** Build a tool from its body + identity. A body's args are inferred from
 *  dsh's parameter schema, so it reads typed fields without annotating them. */
export function defineTool<P extends ParameterSchemaSpec>(
  fn: (args: InferArgs<P>, config?: ToolRunConfig) => Promise<unknown>,
  opts: { name: string; description: string; parameters: P },
): LuckyTool<P> {
  return { ...opts, invoke: fn }
}

/** Per-tool rendering metadata consumed by the clients' tool cards. */
export interface ToolMeta {
  /** Keys from tool args to extract as a display label. E.g. `["command"]` shows `● bash (npx tsc)`. */
  displayKeys: string[]
  /** Custom display-label extractor — wins over `displayKeys`. Used when
   *  the label needs to compose multiple fields (e.g. ask's first question
   *  text). Returning `""` falls back to `displayKeys`. */
  customLabel?: (args: Record<string, unknown>) => string
  /** True if the tool mutates something, which the card renders as an `edit`. */
  mutates?: boolean
  /** True if the tool only reads, which the card renders as a `read`. */
  readOnly?: boolean
}

/** Runtime side-table of per-tool render hints, keyed by tool name. Populated
 *  by the `ToolMeta` decorator as each builtin tool module evaluates. */
export const toolMeta: Record<string, ToolMeta> = {}

/** Register `ToolMeta` onto a tool, auto-inserting into the `toolMeta` map.
 *  Same name as the interface (value/type namespaces); call as
 *  `defineTool(fn, opts, ToolMeta({...}))`. */
export const ToolMeta =
  (meta: ToolMeta) =>
    <T extends { name: string }>(tool: T): T => {
      toolMeta[tool.name] = meta
      return tool
    }
