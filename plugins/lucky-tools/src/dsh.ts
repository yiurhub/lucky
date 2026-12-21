/** The tool contract's dsh side: projecting a `ToolDecl` onto dsh's
 *  `ctx.tools` registry, and keeping one module's registrations in step with
 *  the console's enable/disable store. Every child module of the tools plugin
 *  goes through this file, so a tool module owns only its declarations and the
 *  projection has one implementation to fix.
 *
 *  What the tool IS on the dsh side is dsh's: the definition comes from dsh's
 *  own `defineTool`, which compiles the parameter schema, validates arguments
 *  before executing and guards the presenters, and the declaration already
 *  carries the parameter schema in dsh's own dialect. */
import { type Context, Service } from '@deepseek-ai/cordis'
import type { ToolCallKind, ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { toolMeta, type ToolDecl, type ToolMeta } from '@lucky/tools'
import type { ToolCatalog } from './index.js'

/** Map lucky's ToolMeta render hints onto a dsh pending-call card. */
function presentCallOf(
  toolName: string,
  meta: ToolMeta | undefined,
  args: unknown,
): ToolCallView | undefined {
  const a = (args ?? {}) as Record<string, unknown>
  const label =
    meta?.customLabel?.(a) ||
    (meta?.displayKeys ?? [])
      .map(k => (typeof a[k] === 'string' ? a[k] : ''))
      .filter(Boolean)
      .join(' ')
  const kind: ToolCallKind =
    toolName === 'bash' ? 'execute' : meta?.mutates ? 'edit' : meta?.readOnly ? 'read' : 'other'
  const title = toolName
  return { card: 'generic', title: label ? `${title} (${label})` : title, kind, ...(label ? { rawInput: label } : {}) }
}

/** Adapt one lucky tool to a dsh ToolDefinition. Execution reuses the lucky
 *  implementation (`t.invoke`); the calling session rides `configurable` so a
 *  body that reads it — the persona it edits, the voice it speaks in — reads
 *  the right one, and cancellation forwards `exec.signal`. */
function toDefinition(t: ToolDecl): ToolDefinition {
  const meta = toolMeta[t.name]
  return defineTool({
    name: t.name,
    description: t.description || '',
    // Verbatim: the declaration already carries dsh's parameter schema.
    parameters: t.parameters,
    output: {
      // lucky tools answer with a model-facing string, and one that returns a
      // value instead still has to reach the model intact — so the output is
      // declared as lossless JSON and rendered as one text block either way.
      schema: { type: 'json' },
      render: (_args, value) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
      ],
    },
    async execute(args, exec) {
      const sessionId = exec.agent?.session.header.id
      // A lucky body answers with what it has — a string, or a value it built
      // — and every one of them is lossless JSON, which is what `output.schema`
      // above declares.
      const value = await t.invoke(args as never, {
        signal: exec.signal,
        ...(sessionId ? { configurable: { sessionId: String(sessionId) } } : {}),
      })
      return value as JsonValue
    },
    presentCall: args => presentCallOf(t.name, meta, args as never),
  })
}

/** One module's registered tools, kept in step with the tool store. A service,
 *  not a bus event: the catalog calls `sync()` after a toggle so a tool the
 *  console switched off leaves the model-facing catalog now rather than at the
 *  next restart, and the route and this plugin can load different copies of
 *  lucky's own modules. */
class ToolSet extends Service {
  private readonly disposers = new Map<string, () => void>()

  constructor(
    ctx: Context,
    serviceName: string,
    private readonly declared: readonly ToolDecl[],
    private readonly catalog: ToolCatalog,
  ) {
    super(ctx, serviceName)
  }

  /** Register every tool the store leaves enabled, drop the ones it turned
   *  off, and leave a name a dsh-shipped definition already owns alone — the
   *  reserved Code Mode transport is never taken. */
  sync(): Promise<void> {
    for (const t of this.declared) {
      const on = this.catalog.isEnabled(t.name)
      const disposer = this.disposers.get(t.name)
      if (on && !disposer && t.name !== 'run_code' && !this.ctx.tools.get(t.name)) {
        this.disposers.set(t.name, this.ctx.tools.register(toDefinition(t)))
      } else if (!on && disposer) {
        this.disposers.delete(t.name)
        disposer()
      }
    }
    return Promise.resolve()
  }

  /** Drop every registration this set owns (fiber disposal). */
  stop(): void {
    for (const disposer of this.disposers.values()) disposer()
    this.disposers.clear()
  }
}

/** Mount one tool set as an effect of the calling plugin's fiber: register
 *  what the store leaves enabled at apply, re-sync on every toggle, and drop
 *  the registrations when the fiber disposes. The declarations are also
 *  registered with the console's catalog, which is what lists and toggles the
 *  rows. */
export function mountToolSet(
  ctx: Context,
  opts: {
    service: string
    tools: readonly ToolDecl[]
    label: string
    /** Console grouping source: `builtin` for backend tools, `live2d` for the
     *  stage set. */
    source: string
    /** Whether the console toggle gates this set (default true). */
    toggleable?: boolean
  },
): void {
  const catalog = ctx.get('toolCatalog') as ToolCatalog
  ctx.effect(() => {
    const set = new ToolSet(ctx, opts.service, opts.tools, catalog)
    const untrack = catalog.track(opts.source, opts.tools, { toggleable: opts.toggleable, set })
    set.sync().catch((e: unknown) => { ctx.logger.warn(`${opts.label}: sync failed: ${String(e)}`) })
    return () => {
      untrack()
      set.stop()
    }
  }, opts.label)
}
