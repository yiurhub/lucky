// Tools — list / toggle.
//
// The agent runtime registers every builtin + skill + MCP tool
// into a single `tools` array. This route exposes that list so
// the live2d settings window's Tools tab can render it without
// the renderer having to ship its own copy.
//
// Toggle persists to ~/.lucky/tools.json. Builtin tools are
// always re-enabled on next agent init (the registry re-creates
// them); skill + MCP tools honour the persisted state.

import { mkdir, writeFile, readFile } from 'fs/promises';
import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import { tools } from '@/tools/registry.js';
import { getLuckyDir } from '@/config/index.js';
import { dispatch, EVENTS } from '@/services/bootstrap/events.js';
import { cachedJson, cachedJsonString, invalidate } from '@/services/bootstrap/cache.js';
import logger from '@/utils/logger.js';

const log = logger('tools-route');

const TOOLS_FILE = join(getLuckyDir(), 'tools.json');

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
    const list = tools.map((t) => {
      const isMcp = (t as any)._source === 'mcp';
      return {
        name: t.name,
        description: t.description,
        enabled: state.enabled[t.name] ?? true,
        source: (isMcp ? 'mcp' : 'builtin') as 'builtin' | 'mcp',
        mcpServer: isMcp ? ((t as any)._mcpServer as string | undefined) : undefined,
      };
    });
    return { tools: list, enabled: state.enabled };
  });
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const ToggleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
});

app.post('/toggle', async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const state = await loadState();
  state.enabled[parsed.data.name] = parsed.data.enabled;
  saveState(state);
  log.info({ name: parsed.data.name, enabled: parsed.data.enabled }, 'tool toggled');
  dispatch(EVENTS.TOOL_ENABLED_CHANGED, { name: parsed.data.name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
