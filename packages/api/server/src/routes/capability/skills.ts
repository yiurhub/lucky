// Skills — list / install / uninstall / search.
//
// Backed by `@/services/skill.ts` which reads from ~/.lucky/skills/
// and the skill hub search.

import { join } from 'path';
import { Hono } from 'hono';
import { z } from 'zod';
import { parseSkillContent } from '@mcp-b/agent-skills';
import * as skill from '@lucky/services-skills/skill.js';
import * as registry from '@lucky/services-core/registries.js';
import type { SkillBundle } from '@lucky/services-skills/sources/types.js';
import { cachedByMtimes } from '@lucky/services-bootstrap/cache.js';
import { getLuckyDir } from '@lucky/config-core';
import logger from '@lucky/util-core/logger.js';
import { dispatch, EVENTS } from '@lucky/events-core';

const log = logger('skills-route');

const SKILL_STATE_FILE = join(getLuckyDir(), 'skills.json');

const app = new Hono();

app.get('/', async (c) => {
  // Lucky rows cache on skills dir + state file; the dsh-native registry rows
  // merge live (the registry keeps its own catalog cache, and its mtimes are
  // invisible to the lucky-dir cache keys).
  const lucky = await cachedByMtimes('skills:list', [skill.USER_SKILLS_DIR, SKILL_STATE_FILE], async () => {
    const skills = await skill.list();
    const disabled = await skill.getDisabled();
    return skills.map((s) => {
      // Lucky's own registration into dsh flips both invocation flags together
      // off this same flag — no mixed state exists — so both policy fields
      // mirror it, and must keep mirroring it if that registration ever splits.
      const on = !disabled.has(s.name);
      return {
        ...s,
        enabled: on,
        invocation: { modelInvocable: on, userInvocable: on },
        provider: 'lucky',
        managed: true as const,
      };
    });
  });
  const native = await skill.registrySkills();
  return c.json({ skills: [...lucky, ...native] });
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

app.get('/local-search', async (c) => {
  const parsed = LocalSearchSchema.safeParse({ q: c.req.query('q') ?? '' });
  if (!parsed.success) return c.json({ results: [] });
  const k = parsed.data.q.toLowerCase();
  const local = await skill.search(parsed.data.q);
  const native = (await skill.registrySkills()).filter(
    (s) => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k)
  );
  return c.json({ results: [...local, ...native] });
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

app.get('/search', async (c) => {
  const parsed = SearchSchema.safeParse({ q: c.req.query('q') ?? '' });
  if (!parsed.success) return c.json({ results: [] });
  // Aggregated search across every enabled skills.sh-compatible source.
  // Each hit carries `registryId` so install knows which hub to resolve from.
  const { results, errors } = await registry.search('skill', parsed.data.q);
  return c.json({ results, error: errors.length ? errors.join('; ') : undefined });
});

/** Effective skill sources (built-ins + custom), for the manage-sources UI. */
app.get('/sources', async (c) => {
  return c.json({ sources: await registry.effectiveSources('skill') });
});

// ── Pre-install preview ────────────────────────────────────────────
// Registered ahead of GET /:name — Hono matches routes in registration
// order, so this must come first or "preview" would resolve as a name.
const PREVIEW_MAX_BYTES = 64 * 1024;
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tar|7z|exe|dll|so|dylib|bin|woff2?|ttf|otf|eot|mp3|mp4|wav|ogg|webm)$/i;

// Binary sniff — a NUL byte in the contents means non-text.
const NUL = String.fromCharCode(0);

/** Text files ride their contents up to the size cap; oversized or binary
 *  entries carry the path alone so the payload stays renderable. */
function previewFile(f: { path: string; contents: string }): { path: string; contents?: string } {
  if (BINARY_EXT.test(f.path) || f.contents.includes(NUL) || f.contents.length > PREVIEW_MAX_BYTES) {
    return { path: f.path };
  }
  return f;
}

/** Pre-install preview of a hub skill — the source adapter resolves the id
 *  without writing to disk; SKILL.md is split into frontmatter + body the
 *  same way the installed-detail view does. */
const PreviewSchema = z.object({
  id: z.string().min(1),
  registryId: z.string().optional(),
});

app.get('/preview', async (c) => {
  const parsed = PreviewSchema.safeParse({
    id: c.req.query('id') ?? '',
    registryId: c.req.query('registryId') || undefined,
  });
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  const { id, registryId } = parsed.data;
  const sources = await registry.effectiveSources('skill');
  const src =
    (registryId ? sources.find((s) => s.id === registryId) : undefined) ??
    sources.find((s) => s.id === 'skills.sh') ??
    sources[0];
  if (!src) return c.json({ error: 'No skill source available' }, 404);
  let bundle: SkillBundle;
  try {
    const adapter = await registry.resolveSkillAdapter(src);
    bundle = await adapter.fetch(id, src);
  } catch (e: any) {
    return c.json({ error: e?.message ?? String(e) }, 502);
  }
  if (bundle.files.length === 0) return c.json({ error: `No files found for "${id}"` }, 404);

  const skillMd = bundle.files.find((f) => /(^|\/)skill\.md$/i.test(f.path));
  let frontmatter: Record<string, unknown> = {};
  let body = '';
  if (skillMd) {
    try {
      const parsed2 = parseSkillContent(skillMd.contents);
      frontmatter = { ...parsed2.properties };
      body = parsed2.body;
    } catch {
      body = skillMd.contents; // strict parse failure → hand back the raw file
    }
  }
  return c.json({
    preview: {
      kind: 'skill',
      id,
      registryId: src.id,
      source: bundle.source,
      files: bundle.files.map(previewFile),
      frontmatter,
      body,
    },
  });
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
  const parts = source.split('/').filter(Boolean);
  // Resolve to the canonical install list up front so we know what
  // "done" looks like before we start, then map each completion back
  // to its target id.
  let targets: Array<{ id: string; promise: Promise<skill.InstallResult> }>;
  if (parts.length === 3) {
    targets = [{ id: source, promise: skill.install(source, registryId) }];
  } else if (parts.length === 2) {
    // Bulk install — discover via unified search across all sources
    const { results } = await registry.search('skill', source);
    const seen = new Set<string>();
    targets = [];
    for (const h of results) {
      if (!h.id.startsWith(`${source}/`) || seen.has(h.id)) continue;
      seen.add(h.id);
      targets.push({ id: h.id, promise: skill.install(h.id, h.registryId) });
    }
  } else {
    targets = [];
  }

  if (targets.length === 0) {
    return [
      {
        ok: false,
        error:
          `Could not resolve "${source}" to any hub skill. ` +
          `Pass a hub id (owner/repo/slug) or a source repo (owner/repo).`,
      },
    ];
  }

  return Promise.all(
    targets.map(async ({ id, promise }) => {
      dispatch(EVENTS.SKILL_INSTALL_PROGRESS, { id, status: 'started' });
      const result = await promise;
      dispatch(
        EVENTS.SKILL_INSTALL_PROGRESS,
        result.ok ? { id, status: 'done', name: result.skill?.name } : { id, status: 'failed', error: result.error }
      );
      return result;
    })
  );
}

app.post('/install', async (c) => {
  const raw = await c.req.json().catch(() => ({}));
  const parsed = InstallSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  }
  const results = await runInstallWithProgress(parsed.data.source, parsed.data.registryId);
  log.info(
    { source: parsed.data.source, registryId: parsed.data.registryId, count: results.length },
    'skill install attempted'
  );
  return c.json({ results });
});

app.delete('/:name', async (c) => {
  const name = c.req.param('name');
  if (!(await skill.exists(name)) && (await skill.registryGet(name))) {
    return c.json({ error: 'dsh-native skill — managed outside the lucky skills dir (read-only)' }, 400);
  }
  const r = await skill.uninstall(name);
  if (!r.ok) return c.json({ error: r.error ?? 'Uninstall failed' }, 400);
  return c.json({ ok: true });
});

/** Detail view of one installed skill. The settings panel opens this
 *  on "view details" so the user can read the SKILL.md body, see the
 *  parsed frontmatter, and check install metadata without leaving the
 *  app. Body is the full markdown (including the frontmatter the
 *  parser normally strips) so a power user can audit the source.
 *  A name that only exists in the dsh-native registry resolves there. */
app.get('/:name', async (c) => {
  const name = c.req.param('name');
  const skillRow = await skill.get(name);
  if (!skillRow) {
    const native = await skill.registryGet(name);
    if (!native) return c.json({ error: 'Not found' }, 404);
    return c.json({ skill: native });
  }
  return c.json({
    skill: { ...skillRow, enabled: !(await skill.getDisabled()).has(name), provider: 'lucky', managed: true },
  });
});

const ToggleSchema = z.object({
  enabled: z.boolean(),
});

app.post('/:name/toggle', async (c) => {
  const name = c.req.param('name');
  const exists = await skill.exists(name);
  if (!exists) {
    if (await skill.registryGet(name)) {
      return c.json({ error: 'dsh-native skill — managed outside the lucky skills dir (read-only)' }, 400);
    }
    return c.json({ error: 'Not found' }, 404);
  }
  const raw = await c.req.json().catch(() => ({}));
  const parsed = ToggleSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
  skill.setDisabled(name, parsed.data.enabled);
  log.info({ name, enabled: parsed.data.enabled }, 'skill toggled');
  dispatch(EVENTS.SKILL_ENABLED_CHANGED, { name, enabled: parsed.data.enabled });
  return c.json({ ok: true });
});

export default app;
