// Install sources management — unified across Skills + MCP.
//
// A "source" is a registry the settings window searches/installs from
// (skills.sh for skills, the official MCP registry for MCP, plus any
// user-added custom ones). Both kinds share one manage surface here so the
// settings "来源管理" modal lists/toggles/adds them together. Per-kind
// effective lists are also exposed on /skills/sources and /mcp/sources; this
// route owns the read/write of the user overrides in ~/.lucky/registries.json.

import { Hono } from "hono";
import { z } from "zod";
import { listManageableSources, setManageableSources, type RegistrySource } from "@/services/registry.js";

const app = new Hono();

const SourceSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["skill", "mcp"]),
  name: z.string().min(1),
  baseUrl: z.string().url(),
  builtin: z.boolean(),
  enabled: z.boolean(),
});

app.get("/", (c) => {
  return c.json({ sources: listManageableSources() });
});

const BodySchema = z.object({ sources: z.array(SourceSchema) });

app.put("/", async (c) => {
  const raw = await c.req.json().catch(() => ({ sources: [] }));
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  setManageableSources(parsed.data.sources as Array<RegistrySource & { enabled: boolean }>);
  return c.json({ sources: listManageableSources() });
});

export default app;
