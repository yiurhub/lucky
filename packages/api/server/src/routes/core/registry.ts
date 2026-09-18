// Install sources management — unified across Skills + MCP.

import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  ADAPTER_CATALOG,
  listManageableSources,
  setManageableSources,
  type RegistrySource,
} from '@lucky/services-core/registries.js';
import { cachedJsonString, invalidate } from '@lucky/services-bootstrap/cache.js';
import { getLuckyDir } from '@lucky/config-core';

const app = new Hono();
const REGISTRIES_FILE = join(getLuckyDir(), 'registries.json');

app.get('/', async (c) => {
  const body = await cachedJsonString('registries:manageable', [REGISTRIES_FILE], async () => ({
    sources: await listManageableSources(),
    // Static directory — rides the same cache entry so the UI fetches both
    // in one request.
    adapters: ADAPTER_CATALOG,
  }));
  return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8' });
});

const SourceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['skill', 'mcp', 'provider']),
  name: z.string().min(1),
  baseUrl: z.string(), // may be empty for adapter-driven sources (well-known, url, catalog)
  builtin: z.boolean(),
  enabled: z.boolean(),
  adapter: z.string().optional(),
});

const BodySchema = z.object({ sources: z.array(SourceSchema) });

app.put('/', async (c) => {
  const raw = await c.req.json().catch(() => ({ sources: [] }));
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  await setManageableSources(parsed.data.sources as Array<RegistrySource & { enabled: boolean }>);
  invalidate('registries:manageable');
  return c.json({ sources: await listManageableSources() });
});

export default app;
