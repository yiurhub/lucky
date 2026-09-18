// Tools — list / toggle.
//
// The list is the embedded dsh host's root tool registry — everything the
// plugins register, including the mcp-client rows under
// `mcp__<server>__<tool>`. The agent-preset catalog (bash / read / …) mounts
// per session, so it is not enumerable from here.
//
// Toggle persists to ~/.lucky/tools.json.

import { mkdir, writeFile, readFile } from 'fs/promises';
import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import { getDshContext, isDshHostReady } from '@lucky/dsh-core/host.js';
import { snapshotExternalServers } from '@lucky/services-mcp/index.js';
import { getLuckyDir } from '@lucky/config-core';
import { dispatch, EVENTS } from '@lucky/events-core';
import { cachedJson, cachedJsonString, invalidate } from '@lucky/services-bootstrap/cache.js';
import logger from '@lucky/util-core/logger.js';

const log = logger('tools-route');

const TOOLS_FILE = join(getLuckyDir(), 'tools.json');

/** Structural face of the dsh tools registry — the real type lives in
 *  @deepseek-ai/dsh-tools (peer-only); lucky src stays decoupled from it. */
interface DshToolsFace {
  schemas(): Array<{ name: string; description?: string }>;
}

/** Structural face of the plugin's Live2D tool service. The declarations live
 *  in the desktop app and the plugin compiles them into its own lib at build
 *  time, so they are read off the service rather than imported here. */
interface Live2dToolsFace {
  list(): Array<{ name: string; description: string }>;
}

/** The declared Live2D tools, for the console's grouping and for the rows of
 *  tools the store has turned off. Empty until the host is ready. */
async function live2dTools(): Promise<Array<{ name: string; description: string }>> {
  if (!isDshHostReady()) return [];
  try {
    const ctx = (await getDshContext()) as unknown as { get(name: string): Live2dToolsFace | undefined };
    return ctx.get('luckyLive2dTools')?.list() ?? [];
  } catch (e: any) {
    log.warn({ err: e?.message }, 'live2d tool declarations unavailable');
    return [];
  }
}

/** The model-facing tool set, read live off the dsh host. Empty until the host
 *  is ready — awaiting an unbooting context would stall the route. */
async function liveTools(): Promise<Array<{ name: string; description?: string }>> {
  if (!isDshHostReady()) return [];
  try {
    const ctx = (await getDshContext()) as unknown as { tools?: DshToolsFace };
    return ctx.tools?.schemas() ?? [];
  } catch (e: any) {
    log.warn({ err: e?.message }, 'dsh tool list unavailable');
    return [];
  }
}

interface ToolState {
  enabled: Record<string, boolean>;
}

async function loadState(): Promise<ToolState> {
  return cachedJson<ToolState>('tools:state', TOOLS_FILE, async () => {
    try {
      return JSON.parse(await readFile(TOOLS_FILE, 'utf-8')) as ToolState;
    } catch {
      return { enabled: {} };
    }
  });
}

// Serialise writes so concurrent toggles don't interleave on the
// file (Windows file locking rejects overlapping writes).
let saveQueue: Promise<void> = Promise.resolve();
function saveState(s: ToolState): Promise<void> {
  const next = saveQueue.then(async () => {
    await mkdir(getLuckyDir(), { recursive: true });
    await writeFile(TOOLS_FILE, JSON.stringify(s, null, 2));
    invalidate('tools:state');
    invalidate('tools:list');
    return;
  });
  saveQueue = next.catch(() => undefined);
  return next;
}

const app = new Hono();

app.get('/', async (c) => {
  // Pre-serialise so cache hits skip both the file read and JSON.stringify.
  const body = await cachedJsonString('tools:list', [TOOLS_FILE], async () => {
    const state = await loadState();
    // Attribution: an mcp-client row reports its own namespaced tool names,
    // so the prefix never has to be re-parsed here.
    const mcpServers = new Map<string, string>();
    for (const s of await snapshotExternalServers()) for (const n of s.toolNames) mcpServers.set(n, s.name);
    const declared = await live2dTools();
    const live2dNames = new Set(declared.map((t) => t.name));
    const list = (await liveTools()).map((t) => {
      const mcpServer = mcpServers.get(t.name);
      // Live2D stage tools register like any other lucky tool; the console
      // groups them by their own source, so name them here.
      const source: 'builtin' | 'mcp' | 'live2d' = mcpServer ? 'mcp' : live2dNames.has(t.name) ? 'live2d' : 'builtin';
      return {
        name: t.name,
        description: t.description ?? '',
        enabled: state.enabled[t.name] ?? true,
        source,
        ...(mcpServer ? { mcpServer } : {}),
      };
    });
    // A Live2D tool turned off is not registered, so the registry list above
    // does not contain it — list it from the declarations, or the console
    // could never show it back to be re-enabled.
    const listed = new Set(list.map((t) => t.name));
    for (const t of declared) {
      if (listed.has(t.name)) continue;
      list.push({
        name: t.name,
        description: t.description ?? '',
        enabled: state.enabled[t.name] ?? true,
        source: 'live2d',
      });
    }
    return { tools: list, enabled: state.enabled };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const ToggleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
});

/** Push the toggle to the live2d tool registration — a disabled stage tool
 *  must leave the model-facing catalog now, not at the next restart. The
 *  bridge is the plugin's own service (routes and plugins can load different
 *  copies of lucky's modules, so no shared event emitter). */
async function syncLive2dTools(): Promise<void> {
  if (!isDshHostReady()) return;
  try {
    const ctx = (await getDshContext()) as unknown as { get(name: string): { sync(): Promise<void> } | undefined };
    await ctx.get('luckyLive2dTools')?.sync();
  } catch (e: any) {
    log.warn({ err: e?.message }, 'live2d tool sync failed');
  }
}

app.post('/toggle', async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const state = await loadState();
  state.enabled[parsed.data.name] = parsed.data.enabled;
  // The write settles before the registration re-sync — the sync reads the
  // store back, so a queued write would hand it the previous toggle.
  await saveState(state);
  await syncLive2dTools();
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, 'tool toggled');
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
