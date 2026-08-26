import { tool as lcTool } from 'langchain';
import type { StructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import fg from 'fast-glob';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';
import { extractToolMeta } from '../runtime/tool-meta.js';
import { DEFAULT_SESSION } from './state.js';
import { isDshHostReady, getDshContext } from '@/dsh/host.js';
import logger from '@/utils/logger.js';

const log = logger('tools');

const SELF_DIR = dirname(fileURLToPath(import.meta.url));

export { InteractiveType, ToolMeta, toolMeta, toolDisplayLabel } from './tool.js';

export const tools: StructuredTool[] = [];

let builtinToolsLoaded = false;

export async function initBuiltinTools(): Promise<void> {
  if (builtinToolsLoaded) return;
  builtinToolsLoaded = true;
  const pattern = join(SELF_DIR, '..', 'tools', '**', '*.tool.ts').replace(/\\/g, '/');
  const files = await fg(pattern, { absolute: true });
  const seen = new Set<string>();
  for (const file of files.sort()) {
    try {
      const mod = await import(pathToFileURL(file).href);
      for (const value of Object.values(mod)) {
        if (
          value &&
          typeof value === 'object' &&
          'name' in value &&
          'schema' in value &&
          typeof (value as any).invoke === 'function' &&
          !seen.has((value as any).name)
        ) {
          tools.push(value as StructuredTool);
          seen.add((value as any).name);
        }
      }
    } catch (e: any) {
      log.warn({ file, err: e?.message }, 'failed to load tool file');
    }
  }
  log.info({ count: tools.length, files: files.length }, 'builtin tools loaded');
}

export function wrapAsPassthrough(def: {
  type?: string;
  function?: { name: string; description?: string; parameters?: any };
  name?: string;
  description?: string;
  input_schema?: any;
}): StructuredTool {
  const { name, description, schema } = extractToolMeta(def);
  return lcTool(async () => `${name} (executed client-side via SSE)`, { name, description, schema });
}

export function registerProviderTools(provider: {
  getToolSchemas(): Array<{
    name: string;
    description: string;
    parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  }>;
  handleToolCall?: (name: string, args: Record<string, unknown>, ctx: { sessionId: string }) => Promise<unknown>;
}): void {
  const existing = new Set(tools.map((t) => t.name));
  for (const schema of provider.getToolSchemas()) {
    if (existing.has(schema.name)) continue;
    const wrapped = lcTool(
      async (args: Record<string, unknown>, config?: { configurable?: { sessionId?: string } }) => {
        const sid = config?.configurable?.sessionId ?? DEFAULT_SESSION;
        const result = await provider.handleToolCall!(schema.name, args, { sessionId: sid });
        return typeof result === 'string' ? result : JSON.stringify(result);
      },
      {
        name: schema.name,
        description: schema.description,
        schema: schemaToZod(schema.parameters),
      }
    );
    (wrapped as any)._source = 'provider';
    tools.push(wrapped);
    existing.add(schema.name);
  }
}

function schemaToZod(params: { type: 'object'; properties: Record<string, any>; required?: string[] }) {
  const shape: Record<string, any> = {};
  for (const [key, raw] of Object.entries(params.properties ?? {})) {
    const t = raw?.type;
    if (t === 'string') shape[key] = z.string().optional();
    else if (t === 'integer' || t === 'number') shape[key] = z.number().optional();
    else if (t === 'boolean') shape[key] = z.boolean().optional();
    else if (t === 'array') shape[key] = z.array(z.any()).optional();
    else shape[key] = z.any();
  }
  return z.object(shape);
}

export function syncExternalTools(mcpTools: StructuredTool[]): void {
  for (const t of mcpTools) (t as any)._source = 'mcp';
  const incoming = new Map(mcpTools.map((t) => [t.name, t]));
  for (let i = tools.length - 1; i >= 0; i--) {
    if ((tools[i] as any)._source === 'mcp' && !incoming.has(tools[i].name)) {
      tools.splice(i, 1);
    }
  }
  const existing = new Set(tools.map((t) => t.name));
  for (const t of mcpTools) {
    if (!existing.has(t.name)) {
      tools.push(t);
      existing.add(t.name);
    }
  }
}

// ── dsh ctx.tools union ─────────────────────────────────────────
// The lucky loop consumes the embedded dsh host's tool registry as a SECOND
// source alongside its builtins: every tool any dsh plugin registered that
// lucky does not already own becomes callable from lucky turns. Builtins (and
// the MCP pool synced by syncExternalTools) win on name collisions — the same
// rule @lucky/dsh-tools applies in reverse when projecting into ctx.tools, so
// an MCP tool mirrored out through pushMcpPoolToDsh never registers back in.

/** Structural face of a dsh ToolDefinition — the real interface lives in
 *  @deepseek-ai/dsh-tools (peer-only); lucky src stays decoupled from it. */
interface DshToolDefinitionFace {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  execute(args: unknown, exec: unknown): Promise<unknown>;
}

/** Structural face of the dsh tools service we read (schemas() enumerates
 *  visible names; get() resolves the full definition). */
interface DshToolsRegistryFace {
  schemas(): Array<{ name: string }>;
  get(name: string): DshToolDefinitionFace | undefined;
}

/** Adapter cache keyed by tool name; rebuilt only when the registry hands us
 *  a different definition object for the same name (plugin reload). */
const dshAdapters = new Map<string, { def: DshToolDefinitionFace; tool: StructuredTool }>();

let dshExecSeq = 0;

/** Build the minimal ToolRunContext a dsh tool body may touch: call identity,
 *  arguments, cancellation. No owning agent — session-scoped dsh tools
 *  (todo/goal) reject with their own error, which surfaces as a tool error. */
function dshExecFor(name: string, args: unknown, signal: AbortSignal | undefined): unknown {
  const callId = `lucky_${++dshExecSeq}`;
  return {
    callId,
    rootCallId: callId,
    name,
    arguments: args,
    signal: signal ?? new AbortController().signal,
    deferContext: () => {},
  };
}

/** JSON Schema → zod for bindTools fidelity: required-ness, enums and
 *  property descriptions survive to the provider wire schema. */
function jsonSchemaToZod(params: Record<string, unknown>): z.ZodTypeAny {
  const props = (params.properties ?? {}) as Record<string, any>;
  const required = new Set<string>((params.required as string[] | undefined) ?? []);
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, raw] of Object.entries(props)) {
    let base: z.ZodTypeAny;
    switch (raw?.type) {
      case 'string':
        base = Array.isArray(raw.enum) && raw.enum.length > 0 ? z.enum(raw.enum as [string, ...string[]]) : z.string();
        break;
      case 'integer':
      case 'number':
        base = z.number();
        break;
      case 'boolean':
        base = z.boolean();
        break;
      case 'array':
        base = z.array(z.any());
        break;
      default:
        base = z.any();
    }
    if (raw?.description) base = base.describe(String(raw.description));
    shape[key] = required.has(key) ? base : base.optional();
  }
  return z.object(shape);
}

/** Wrap one dsh definition into a lucky StructuredTool whose body forwards to
 *  def.execute with the turn's abort signal. */
function dshToolAdapter(def: DshToolDefinitionFace): StructuredTool {
  const schema = jsonSchemaToZod(def.parameters ?? {});
  const wrapped = lcTool(
    async (args: Record<string, unknown>, config?: { signal?: AbortSignal }) => {
      const out = await def.execute(args ?? {}, dshExecFor(def.name, args ?? {}, config?.signal));
      return typeof out === 'string' ? out : JSON.stringify(out);
    },
    { name: def.name, description: def.description || '', schema }
  );
  (wrapped as any)._source = 'dsh';
  return wrapped;
}

/** Union ctx.tools into lucky's pool. Called per turn before bindTools;
 *  no-op until the dsh host is up, cheap when the visible set is unchanged
 *  (definition identity check skips rewrapping). Removal-on-absence mirrors
 *  syncExternalTools so a plugin unload drops its adapters next turn. */
export async function syncDshTools(): Promise<void> {
  if (!isDshHostReady()) return;
  try {
    const ctx = await getDshContext();
    const registry = (ctx as unknown as { tools?: DshToolsRegistryFace }).tools;
    if (!registry) return;
    const owned = new Set(tools.map((t) => t.name));
    const incoming = new Map<string, DshToolDefinitionFace>();
    for (const s of registry.schemas()) {
      // run_code is the reserved Code Mode transport — executing it locally
      // needs the code runtime lucky doesn't host.
      if (s.name === 'run_code' || owned.has(s.name)) continue;
      const def = registry.get(s.name);
      if (def) incoming.set(s.name, def);
    }
    for (let i = tools.length - 1; i >= 0; i--) {
      if ((tools[i] as any)._source === 'dsh' && !incoming.has(tools[i].name)) {
        tools.splice(i, 1);
      }
    }
    for (const [name, def] of incoming) {
      const cached = dshAdapters.get(name);
      if (cached?.def === def) continue;
      const idx = tools.findIndex((t) => t.name === name && (t as any)._source === 'dsh');
      if (idx >= 0) tools.splice(idx, 1);
      const tool = dshToolAdapter(def);
      dshAdapters.set(name, { def, tool });
      tools.push(tool);
    }
  } catch (e: any) {
    log.debug({ err: e?.message ?? String(e) }, 'dsh tools sync skipped');
  }
}
