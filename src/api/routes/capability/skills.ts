// Skills — list / install / uninstall / search.
//
// Backed by `@/services/skill.ts` which reads from ~/.lucky/skills/
// and the skill hub search. The renderer shows a read-only list
// today; install/uninstall are wired to the same backend service
// the TUI uses.

import { Hono } from "hono";
import { z } from "zod";
import { join } from "path";
import * as skill from "@/services/skills/skill.js";
import { PLUGINS_DIR } from "@/services/plugins/install.js";
import * as registry from "@/services/plugins/registry.js";
import { cachedJsonString } from "@/services/bootstrap/cache.js";
import { getLuckyDir } from "@/config/index.js";
import logger from "@/utils/logger.js";
import { dispatch, EVENTS } from "@/services/bootstrap/events.js";

const log = logger("skills-route");

const SKILL_STATE_FILE = join(getLuckyDir(), "skills.json");

const app = new Hono();

app.get("/", async (c) => {
  // Cache on skills dir + state file + plugins dir (a plugin install/uninstall
  // changes PLUGINS_DIR's mtime); pre-serialise to skip c.json's per-poll
  // JSON.stringify.
  const body = await cachedJsonString(
    "skills:list",
    [skill.USER_SKILLS_DIR, SKILL_STATE_FILE, PLUGINS_DIR],
    async () => {
      const skills = await skill.list();
      const disabled = await skill.getDisabled();
      return {
        skills: skills.map((s) => ({ ...s, enabled: !disabled.has(s.name) })),
      };
    },
  );
  return c.body(body, 200, { "Content-Type": "application/json; charset=utf-8" });
});

/** Local search across installed skills. The hub has its own /search
 *  endpoint; this one is purely against the on-disk `~/.lucky/skills/`
 *  tree so the UI can render "已安装" results even when the hub is
 *  unreachable, or before the user has any network roundtrip.
 *  Min length 1 — the install dir is bounded (a few dozen at most)
 *  so a single character is enough to disambiguate. */
const LocalSearchSchema = z.object({
  q: z.string().min(1).max(100),
});

app.get("/local-search", async (c) => {
  const parsed = LocalSearchSchema.safeParse({ q: c.req.query("q") ?? "" });
  if (!parsed.success) return c.json({ results: [] });
  const results = await skill.search(parsed.data.q);
  return c.json({ results });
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
  // Aggregated search across every enabled skills.sh-compatible source.
  // Each hit carries `registryId` so install knows which hub to resolve from.
  const { results, errors } = await registry.search("skill", parsed.data.q);
  return c.json({ results, error: errors.length ? errors.join("; ") : undefined });
});

/** Effective skill sources (built-ins + custom), for the manage-sources UI. */
app.get("/sources", async (c) => {
  return c.json({ sources: await registry.effectiveSources("skill") });
});

const InstallSchema = z.object({
  /** Either a hub skill id (`owner/repo/slug`) for a single install,
   *  or a source repo (`owner/repo`) to bulk-install every skill under it.
   *  The shape decides which service function runs — keeps the frontend
   *  ignorant of how the hub models packages. */
  source: z.string().min(1),
  /** Which source to install from (defaults to the configured skills.sh hub).
   *  Carried through from the search hit that originated the install. */
  registryId: z.string().optional(),
});

/** Run an install (single or source) while emitting one progress event
 *  per skill so a frontend subscribed to `skill:install:progress` can
 *  show a spinner / progress bar / per-row status. The final HTTP
 *  response still carries the full result list — the events are an
 *  enhancement for UX, not a replacement for the response. */
async function runInstallWithProgress(source: string, registryId?: string) {
  const parts = source.split("/").filter(Boolean);
  // Resolve to the canonical install list up front so we know what
  // "done" looks like before we start, then map each completion back
  // to its target id.
  let targets: Array<{ id: string; promise: Promise<skill.InstallResult> }>;
  if (parts.length === 3) {
    targets = [{ id: source, promise: skill.install(source, registryId) }];
  } else if (parts.length === 2) {
    // Bulk install — discover via unified search across all sources
    const { results } = await registry.search("skill", source);
    const seen = new Set<string>();
    targets = [];
    for (const h of results) {
      if (!h.id.startsWith(source + "/") || seen.has(h.id)) continue;
      seen.add(h.id);
      targets.push({ id: h.id, promise: skill.install(h.id, h.registryId) });
    }
  } else {
    targets = [];
  }

  if (targets.length === 0) {
    return [{
      ok: false,
      error: `Could not resolve "${source}" to any hub skill. ` +
        `Pass a hub id (owner/repo/slug) or a source repo (owner/repo).`,
    }];
  }

  return Promise.all(
    targets.map(async ({ id, promise }) => {
      dispatch(EVENTS.SKILL_INSTALL_PROGRESS, { id, status: "started" });
      const result = await promise;
      dispatch(
        EVENTS.SKILL_INSTALL_PROGRESS,
        result.ok
          ? { id, status: "done", name: result.skill?.name }
          : { id, status: "failed", error: result.error },
      );
      return result;
    }),
  );
}

app.post("/install", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = InstallSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const results = await runInstallWithProgress(parsed.data.source, parsed.data.registryId);
  log.info({ source: parsed.data.source, registryId: parsed.data.registryId, count: results.length }, "skill install attempted");
  return c.json({ results });
});

/** Save a cron skill suggestion (aioncore saveSkill parity) — the content is
 *  the raw SKILL.md the agent wrote into <workspace>/SKILL_SUGGEST.md; it is
 *  validated then persisted to <skills>/cron-<jobId>/SKILL.md so the skills
 *  list + the detector's has-skill check see it. */
const CreateSkillSchema = z.object({
  jobId: z.string().min(1).max(64),
  content: z.string().min(1),
});

app.post("/create", async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = CreateSkillSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }
  const { saveCronSkill } = await import("@/services/scheduler/skill-suggest.js");
  const result = await saveCronSkill(parsed.data.jobId, parsed.data.content);
  if (!result.ok) return c.json({ error: result.error ?? "save failed" }, 400);
  return c.json({ ok: true });
});

app.delete("/:name", async (c) => {
  const name = c.req.param("name");
  const r = await skill.uninstall(name);
  if (!r.ok) return c.json({ error: r.error ?? "Uninstall failed" }, 400);
  return c.json({ ok: true });
});

/** Detail view of one installed skill. The settings panel opens this
 *  on "view details" so the user can read the SKILL.md body, see the
 *  parsed frontmatter, and check install metadata without leaving the
 *  app. Body is the full markdown (including the frontmatter the
 *  parser normally strips) so a power user can audit the source. */
app.get("/:name", async (c) => {
  const name = c.req.param("name");
  const skillRow = await skill.get(name);
  if (!skillRow) return c.json({ error: "Not found" }, 404);
  return c.json({ skill: { ...skillRow, enabled: !(await skill.getDisabled()).has(name) } });
});

const ToggleSchema = z.object({
  enabled: z.boolean(),
});

app.post("/:name/toggle", async (c) => {
  const name = c.req.param("name");
  const exists = await skill.exists(name);
  if (!exists) return c.json({ error: "Not found" }, 404);
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  skill.setDisabled(name, parsed.data.enabled);
  log.info({ name, enabled: parsed.data.enabled }, "skill toggled");
  dispatch(EVENTS.SKILL_ENABLED_CHANGED, { name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;