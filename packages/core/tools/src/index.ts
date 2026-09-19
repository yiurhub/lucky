/** The tool contract, in one place: the `defineTool` factory a tool body is
 *  built with and the `ToolMeta` render-hint side-table read when the tool is
 *  projected onto a dsh tool definition. Consumed as `@lucky/tools` by the
 *  backend, the desktop renderer and the dsh tool plugins alike — the contract
 *  has one owner, so a tool declared anywhere reads the same. */
import type { z } from 'zod'

/** Call config a tool body receives: cancellation + the session it binds to.
 *  The dsh-side registration always passes `signal`; `sessionId` is present
 *  only when the caller has one bound. */
export interface ToolRunConfig {
  signal?: AbortSignal
  configurable?: { sessionId?: string }
}

/** The implementation object a dsh tool plugin projects into `ctx.tools`:
 *  identity + the zod `schema` it converts to JSON Schema. */
export interface LuckyTool<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  schema: S
  invoke(args: z.infer<S>, config?: ToolRunConfig): Promise<unknown>
}

/** Build a tool from its body + identity. Args are inferred from the zod
 *  schema, so a body reads typed fields without annotating them. */
export function defineTool<S extends z.ZodTypeAny>(
  fn: (args: z.infer<S>, config?: ToolRunConfig) => Promise<unknown>,
  opts: { name: string; description: string; schema: S },
): LuckyTool<S> {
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
