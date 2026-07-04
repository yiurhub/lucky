/** Persona HTTP routes — list / create / update / remove. Wraps the persona
 *  service over HTTP so the lucky-live2d renderer flows through the same
 *  backend layer as cron, skills, and MCP (and benefits from validation +
 *  logging/audit middleware). Inbound payload matches a Partial<Persona>;
 *  only mutable fields are accepted, and writePersona rebuilds the on-disk
 *  shape so renderer-supplied extras never leak into persona.json. */

import { Hono } from "hono";
import { z } from "zod";
import { existsSync, rmSync } from "fs";
import { join } from "path";
import * as persona from "@/services/persona.js";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";

const log = logger("personas-route");

const app = new Hono();

app.get("/", (c) => {
  return c.json({ personas: persona.listPersonas() });
});

app.get("/current", (c) => {
  return c.json({ persona: persona.getActivePersona() });
});

// The persona schema has a strict live2d_config shape; the renderer only
// sends mutable fields, so live2d_config isn't validated here — writePersona
// merges onto the existing record and the strict shape is preserved by the
// service layer. `character` is optional — buildPersonaPrompt already guards
// on missing/empty values, and a required field caused misleading 400s on
// the renderer's "leave blank" path.
const CreateSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/, "id must be kebab-case"),
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
});

const UpdateSchema = z.object({
  name: z.string().min(1),
  character: z.string().optional(),
  voice: z.string().optional(),
  traits: z.array(z.string()).optional(),
  backstory: z.string().optional(),
  emotionVector: z.array(z.string()).optional(),
});

app.post("/", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const data = parsed.data;
  if (persona.getPersona(data.id)) return c.json({ error: `persona already exists: ${data.id}` }, 409);
  const existing = persona.getPersona(data.id);
  persona.writePersona({ ...(existing ?? {}), ...data, id: data.id } as Parameters<typeof persona.writePersona>[0]);
  log.info({ id: data.id }, "persona created");
  return c.json({ ok: true, id: data.id, persona: persona.getPersona(data.id) });
});

app.put("/:id", async (c) => {
  const id = c.req.param("id");
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: "Invalid id" }, 400);
  const existing = persona.getPersona(id);
  if (!existing) return c.json({ error: "Persona not found" }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = UpdateSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  const data = parsed.data;
  persona.writePersona({ ...existing, ...data, id } as Parameters<typeof persona.writePersona>[0]);
  log.info({ id }, "persona updated");
  return c.json({ ok: true, id, persona: persona.getPersona(id) });
});

app.delete("/:id", (c) => {
  const id = c.req.param("id");
  if (!id.match(/^[a-z0-9][a-z0-9_-]*$/)) return c.json({ error: "Invalid id" }, 400);
  if (!persona.getPersona(id)) return c.json({ error: "Persona not found" }, 404);
  const dir = join(getLuckyDir(), "characters", id);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  log.info({ id }, "persona removed");
  return c.json({ ok: true });
});

export default app;
