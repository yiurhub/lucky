// Skills — list / install / uninstall / search.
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

/** Remote search against the skills.sh hub. The renderer's
 *  Skills tab debounces user input and calls this so the user
 *  can browse + install from the hub without leaving the
 *  settings window. Empty / short queries are rejected by the
 *  hub itself; we surface the failure as a 200 with an empty
 *  list rather than a 4xx so the UI can render a clean "no
 *  results" state without an error banner. */
const SearchSchema = z.object({
  q: z.string().min(1).max(100),
});

app.get("/search", async (c) => {
  const parsed = SearchSchema.safeParse({ q: c.req.query("q") ?? "" });
  if (!parsed.success) return c.json({ results: [] });
  try {
    const hits = await skill.searchHub(parsed.data.q);
    return c.json({ results: hits });
  } catch (e) {
    log.warn({ err: (e as Error).message, q: parsed.data.q }, "skills hub search failed");
    return c.json({ results: [], error: (e as Error).message });
  }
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
