/**
 * Lucky tool-persona plugin — dsh-native registration of lucky's `edit_persona`
 * tool. The implementation object stays in lucky's own module graph (a real module edge, not a copy); this side
 * owns only the ctx.tools registration, the schema projection, and the
 * pending-call card hints. When a dsh-shipped tool already owns a registered
 * name, that definition keeps the slot and nothing registers here.
 */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { ToolCallKind, ToolCallView, ToolDefinition } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { editPersonaTool } from '@lucky/persona/edit-persona.tool.js'
import { toolMeta, type LuckyTool, type ToolMeta } from '@lucky/tools'
import { enabledTools } from '@lucky/tools/tool-store.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-tool-persona'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['tools'] as const

/** Plugin configuration schema (no options — registration is unconditional). */
export const Config = z.object({})

export interface ResolvedConfig extends Record<string, unknown> {}

/** Convert a tool's zod schema to a plain JSON Schema object for dsh.
 *  Falls back to an empty open object — a tool whose schema fails to
 *  convert still registers (raw tools own their input validation). */
function jsonSchemaOf(t: LuckyTool): Record<string, unknown> {
  try {
    const { $schema: _drop, ...rest } = zodToJsonSchema(t.schema as never, { target: 'openApi3' }) as Record<
      string,
      unknown
    >
    void _drop
    return rest
  } catch {
    return { type: 'object', properties: {} }
  }
}

/** Map lucky's ToolMeta render hints onto a dsh pending-call card. */
function presentCallOf(toolName: string, meta: ToolMeta | undefined, args: unknown): ToolCallView | undefined {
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

/** Adapt one lucky tool to a dsh ToolDefinition. Execution reuses
 *  the lucky implementation (`t.invoke`) — sessionId falls back to lucky's
 *  default session, cancellation forwards `exec.signal`. */
function toDefinition(t: LuckyTool): ToolDefinition {
  const meta = toolMeta[t.name]
  return {
    name: t.name,
    description: t.description || '',
    parameters: jsonSchemaOf(t),
    output: {
      // lucky tools return model-facing strings; the value passes through
      // unconstrained and renders as one text block.
      schema: {},
      render: (_args: unknown, value: unknown) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
      ],
    },
    async execute(args: unknown, exec) {
      // The call runs on behalf of one session: the body edits THAT session's
      // persona, and without the id it would fall back to the default one.
      const sessionId = exec.agent?.session.header.id
      return await t.invoke(args, {
        signal: exec.signal,
        ...(sessionId ? { configurable: { sessionId: String(sessionId) } } : {}),
      })
    },
    presentCall: (args: unknown) => presentCallOf(t.name, meta, args),
  }
}

/** Registration bridge — the tools route calls `sync()` after a toggle, so a
 *  tool the console switched off leaves the model-facing catalog now rather
 *  than at the next restart. A service, not a bus event: the route and this
 *  plugin can load different copies of lucky's own modules. */
class EditPersonaToolSet extends Service {
  private dispose: (() => void) | undefined

  constructor(ctx: Context) {
    super(ctx, 'luckyToolPersona')
  }

  /** Register the tool the store leaves enabled, drop it when the console
   *  turned it off. A dsh-shipped definition (or any other plugin) keeps an
   *  already-taken slot; the reserved Code Mode transport is never taken. */
  async sync(): Promise<void> {
    const name = editPersonaTool.name
    const on = (await enabledTools())[name] ?? true
    if (on && !this.dispose && name !== 'run_code' && !this.ctx.tools.get(name)) {
      this.dispose = this.ctx.tools.register(toDefinition(editPersonaTool))
    } else if (!on && this.dispose) {
      this.dispose()
      this.dispose = undefined
    }
  }

  /** The declared tool as name + description — where the console lists a row
   *  from while the store has it switched off (an unregistered tool is absent
   *  from the dsh registry). */
  list(): Array<{ name: string; description: string }> {
    return [{ name: editPersonaTool.name, description: editPersonaTool.description }]
  }

  /** Drop the registration this set owns (fiber disposal). */
  stop(): void {
    this.dispose?.()
    this.dispose = undefined
  }
}

/**
 * Plugin apply function — called by dsh when the aggregate mounts this
 * plugin (or by a loader row once per-tool rows replace the aggregate).
 * Registration follows the store at apply and on every settings toggle,
 * which the tools route pushes through the bridge service.
 */
export function apply(ctx: Context, _config?: ResolvedConfig): void {
  ctx.effect(() => {
    const tools = new EditPersonaToolSet(ctx)
    tools.sync().catch((e: unknown) => { ctx.logger.warn(`lucky-tool-persona: sync failed: ${String(e)}`) })
    return () => { tools.stop() }
  }, 'lucky-tool-persona')
}
