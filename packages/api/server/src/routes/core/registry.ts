// Install sources management — unified across Skills + MCP.

import { Hono } from 'hono'
import { z } from 'zod'
import {
  registryAdapterCatalog,
  listManageableSources,
  setManageableSources,
  type RegistrySource,
} from '@lucky/registry'
import { invalidate } from '@lucky/bootstrap/cache.js'

const app = new Hono()

app.get('/', async (c) => {
  // Adapter rows are dynamic: a host plugin may register one at boot.
  return c.json({ sources: await listManageableSources(), adapters: registryAdapterCatalog() })
})

const SourceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['skill', 'mcp', 'provider']),
  name: z.string().min(1),
  baseUrl: z.string(), // may be empty for adapter-driven sources (well-known, url, catalog)
  builtin: z.boolean(),
  enabled: z.boolean(),
  adapter: z.string().optional(),
})

const BodySchema = z.object({ sources: z.array(SourceSchema) })

app.put('/', async (c) => {
  const raw = (await c.req.json().catch(() => ({ sources: [] }))) as unknown
  const parsed = BodySchema.safeParse(raw)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }
  await setManageableSources(parsed.data.sources as Array<RegistrySource & { enabled: boolean }>)
  invalidate('registries:manageable')
  return c.json({ sources: await listManageableSources() })
})

export default app
