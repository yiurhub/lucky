// Skills — list / install / uninstall.
//
// Backed by `@/services/skill.ts` which reads from ~/.lucky/skills/
// and the skill hub search. The renderer shows a read-only list
// today; install/uninstall are wired to the same backend service
// the TUI uses.

import { Hono } from "hono";
import { z } from "zod";
import * as skill from "@/services/skill.js";
import logger from "@/utils/logger.js";

const log = logger("skills-route");

const app = new Hono();

app.get("/", async (c) => {
  const skills = await skill.list();
  return c.json({ skills });
});

const InstallSchema = z.object({
  /** Either a hub skill id (resolved via search) or a local path / git url. */
  source: z.string().min(1),
});

app.post("/install", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = InstallSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const result = await skill.installSource(parsed.data.source);
  log.info({ source: parsed.data.source, count: result.length }, "skill install attempted");
  return c.json({ results: result });
});

app.delete("/:name", async (c) => {
  const name = c.req.param("name");
  const r = await skill.uninstall(name);
  if (!r.ok) return c.json({ error: r.error ?? "Uninstall failed" }, 400);
  return c.json({ ok: true });
});

export default app;
