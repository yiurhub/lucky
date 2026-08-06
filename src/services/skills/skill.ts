/**
 * Skill hub, installation, and prompt-loading service.
 *
 * Skills live in `<SKILLS_DIR>/<name>/SKILL.md`. They are discovered and
 * downloaded through the **skills.sh hub** — `https://skills.sh/api/...`
 * — which is the open registry the Vercel Labs `skills` CLI is built on.
 * Two endpoints cover everything we need:
 *
 *   - `GET /api/search?q=...`     → list of `{ id, name, source, installs }`
 *   - `GET /api/download/<owner>/<repo>/<slug>`
 *                                → `{ files: [{ path, contents }] }`
 *
 * No tarballs, no git, no GitHub API tokens. The hub returns the raw
 * file contents straight as JSON, so install is just `for (file) write`.
 *
 * The heavy lifting on the resulting SKILL.md (parse / validate /
 * prompt rendering) is delegated to `@mcp-b/agent-skills` — same
 * library the rest of the agent context uses.
 */
import { mkdir, readFile, writeFile, readdir, stat, rename, rm, access } from "node:fs/promises";
import { join, dirname, resolve, sep } from "node:path";
import { parseSkillContent, validateSkillContent, toPrompt, type SkillProperties } from "@mcp-b/agent-skills";
import { getLuckyDir } from "@/config/index.js";
import { hasInjectionPattern as scanForInjection } from "@/utils/scan.js";
import { sourceBaseUrl } from "@/services/plugins/registry.js";
import logger from "@/utils/logger.js";
import { invalidate as invalidateCache } from "@/services/bootstrap/cache.js";
import { PLUGINS_DIR } from "../plugins/install.js";

const log = logger("skill");
/** Canonical user-installed skills root. Plugin-contributed skills are
 *  registered as additional roots via {@link registerSkillRoot} — this is
 *  the only root the hub install/uninstall path writes to. */
export const USER_SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");
// Internal alias so the local references in this file stay short.
const SKILLS_DIR = USER_SKILLS_DIR;
const SKILL_STATE_FILE = join(getLuckyDir(), "skills.json");
const TIMEOUT_MS = 30_000;

interface SkillState { disabled: string[] }
async function readSkillState(): Promise<SkillState> {
  try {
    const parsed = JSON.parse(await readFile(SKILL_STATE_FILE, "utf-8")) as { disabled?: string[] };
    return { disabled: Array.isArray(parsed.disabled) ? parsed.disabled : [] };
  } catch { return { disabled: [] }; }
}
async function writeSkillState(s: SkillState): Promise<void> {
  await mkdir(getLuckyDir(), { recursive: true });
  // Atomic write via rename — same pattern as config/index.ts so a
  // half-written file can't leave the disabled set inconsistent.
  const tmp = SKILL_STATE_FILE + ".tmp";
  await writeFile(tmp, JSON.stringify(s, null, 2));
  await rename(tmp, SKILL_STATE_FILE);
}

export async function getDisabled(): Promise<Set<string>> {
  return new Set((await readSkillState()).disabled);
}

export async function setDisabled(name: string, enabled: boolean): Promise<void> {
  const cur = (await readSkillState()).disabled;
  const next = enabled ? cur.filter((n) => n !== name) : cur.includes(name) ? cur : [...cur, name];
  if (next.length === cur.length && next.every((n, i) => n === cur[i])) return;
  await writeSkillState({ disabled: next });
}

// ── Types ──────────────────────────────────────────────────────
export interface HubSkill {
  /** "anthropics/skills/pdf" — pass straight back to install() */
  id: string;
  skillId: string;
  name: string;
  /** repo owner/name, e.g. "anthropics/skills" */
  source: string;
  installs: number;
}

export interface InstalledSkill {
  name: string;
  description: string;
  source: string;
  /** Which root contributed this skill — "user" or "plugin:<name>". User
   *  skills win on name collisions; the value flows to the API + prompt. */
  origin: string;
  path: string;
  /** Wall-clock time of install (ms since epoch), read from
   *  the per-skill `.skill-source.json` sidecar; falls back to
   *  the skill directory's mtime for legacy installs. */
  installedAt: number;
  properties: SkillProperties;
  body: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  installed: boolean;
  available: boolean;
  source?: string;
  installedPath?: string;
  integrity?: SkillIntegrity;
}

export interface SkillIntegrity {
  ok: boolean;
  name: string;
  issues: string[];
}

export interface InstallResult {
  ok: boolean;
  skill?: InstalledSkill;
  error?: string;
}

// ── HTTP helper ────────────────────────────────────────────────
// The hub base URL is resolved per-call from the registry layer (default
// skills.sh; overridable via registries.json) so install/search can target any
// skills.sh-compatible mirror, not a hardcoded host.
async function hubGet<T>(path: string, baseUrl: string): Promise<T> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}${path}`, { signal: c.signal });
    if (!res.ok) throw new Error(`hub HTTP ${res.status} ${res.statusText}`);
    return await res.json() as T;
  } finally { clearTimeout(t); }
}

// ── Hub: search + download ─────────────────────────────────────
interface HubDownload { files: Array<{ path: string; contents: string }> }

/** Search a skills.sh-compatible registry. The hub returns matches ranked by
 *  installs; empty query is a no-op (hub rejects it anyway). `baseUrl` defaults
 *  to the configured skills.sh source. Multi-source aggregation lives in
 *  @/services/registry.ts; this is the single-hub primitive. */
export async function searchHub(query: string, baseUrl?: string): Promise<HubSkill[]> {
  if (query.trim().length < 2) return [];
  const url = baseUrl ?? await sourceBaseUrl("skills.sh");
  const j = await hubGet<{ skills: HubSkill[] }>(`/api/search?q=${encodeURIComponent(query.trim())}`, url);
  return j.skills ?? [];
}

/** Resolve a hub id `owner/repo/slug` into its files. Throws on network
 *  or HTTP failure so the caller can decide whether to surface the error. */
export async function downloadHub(id: string, baseUrl?: string): Promise<Array<{ path: string; contents: string }>> {
  const parts = id.split("/");
  if (parts.length !== 3) throw new Error(`invalid hub id "${id}" (expected owner/repo/slug)`);
  const [owner, repo, slug] = parts;
  const url = baseUrl ?? await sourceBaseUrl("skills.sh");
  const j = await hubGet<HubDownload>(`/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`, url);
  return j.files ?? [];
}

// ── Local install ──────────────────────────────────────────────
async function ensureDir(p: string): Promise<void> { await mkdir(p, { recursive: true }); }
async function pathExists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}
const metadataFile = (skillDir: string) => join(skillDir, ".skill-source.json");
async function readSourceMeta(skillDir: string): Promise<{ source: string; installedAt?: number }> {
  try { return JSON.parse(await readFile(metadataFile(skillDir), "utf-8")); }
  catch { return { source: "local" }; }
}

/** A skill source root. The user root (`workspaces/skills`) is always present;
 *  plugin roots are added by the plugin loader for each `provides: ["skill"]`
 *  plugin. Roots are scanned live on every {@link list} call. */
export interface SkillRoot {
  origin: string;
  dir: string;
}

const skillRoots: SkillRoot[] = [{ origin: "user", dir: USER_SKILLS_DIR }];

/** Register an additional skill root (a plugin's `skills/` dir, or the plugin
 *  dir itself when it carries a root-level SKILL.md). Idempotent by origin.
 *  The dir is read on every {@link list} call, so edits land next turn — no
 *  materialisation, no watcher. */
export function registerSkillRoot(origin: string, dir: string): void {
  // Dedupe by dir (the physical entity); a plugin may register both its
  // skills/ subdir and its own root under one origin.
  if (skillRoots.some((r) => r.dir === dir)) return;
  skillRoots.push({ origin, dir });
  invalidateCache("skills:list");
}

/** Drop every root tagged with `origin` (e.g. on plugin uninstall — a plugin
 *  may have registered more than one). The dirs themselves are untouched. */
export function unregisterSkillRoot(origin: string): void {
  for (let i = skillRoots.length - 1; i >= 0; i--) {
    if (skillRoots[i].origin === origin) skillRoots.splice(i, 1);
  }
  invalidateCache("skills:list");
}

/** First non-empty, non-heading markdown line — the fallback description when
 *  frontmatter omits one (CC loadSkillsDir tolerance: a valid skill without a
 *  description shouldn't be silently dropped). */
function firstMarkdownLine(md: string): string {
  const first = md.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
  return (first ?? "").slice(0, 120);
}

/** Lenient SKILL.md parse — CC `loadSkillsDir` tolerance. `parseSkillContent`
 *  throws on missing name/description or malformed frontmatter; a strict
 *  failure must not drop a legitimate skill. Falls back: name from the dir
 *  name, description from the first markdown line, manual frontmatter strip. */
function parseSkillLenient(content: string, fallbackName: string): { name: string; description: string; body: string } {
  try {
    const { properties, body } = parseSkillContent(content);
    return {
      name: properties.name?.trim() ? properties.name : fallbackName,
      description: properties.description?.trim() ? properties.description : firstMarkdownLine(body),
      body,
    };
  } catch {
    const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    const body = m ? m[2] : content;
    return { name: fallbackName, description: firstMarkdownLine(body), body };
  }
}

/** CC `getPromptForCommand` preprocessing (loadSkillsDir.ts:344-398): prepend
 *  the skill's base directory so bash-capable skills can reference bundled
 *  scripts, and expand the two skill-scoped placeholders CC/Hermes guarantee
 *  (${CLAUDE_SKILL_DIR} → the skill's own dir, forward-slashed on Windows;
 *  ${CLAUDE_SESSION_ID} → the active session). Skills that depend on these
 *  (pdf/docx/xlsx wrappers invoking bundled scripts) currently break in lucky
 *  because neither is substituted. */
export function preprocessSkillContent(content: string, skillDir?: string, sessionId?: string): string {
  let out = content;
  if (skillDir) {
    const dir = process.platform === "win32" ? skillDir.replace(/\\/g, "/") : skillDir;
    out = out.replace(/\$\{CLAUDE_SKILL_DIR\}/g, dir);
  }
  if (sessionId) out = out.replace(/\$\{CLAUDE_SESSION_ID\}/g, sessionId);
  return out;
}

/** Parse one SKILL.md into an InstalledSkill tagged with its origin. Shared by
 *  the root-level and per-child scan paths of {@link list}. */
async function parseOne(skillDir: string, skillMd: string, origin: string, fallbackName: string): Promise<InstalledSkill | null> {
  try {
    const content = await readFile(skillMd, "utf-8");
    const { name, description, body } = parseSkillLenient(content, fallbackName);
    // install() writes a sidecar with the hub id + wall-clock time; plugin
    // skills have none, so installedAt falls back to the dir mtime.
    const meta = await readSourceMeta(skillDir);
    let installedAt: number = meta.installedAt ?? 0;
    if (!installedAt) try { installedAt = (await stat(skillDir)).mtimeMs; } catch { /* leave 0 */ }
    return {
      name,
      description,
      source: meta.source,
      origin,
      path: skillDir,
      installedAt,
      properties: { name, description } as SkillProperties,
      body,
    };
  } catch (e: any) {
    log.warn({ skill: fallbackName, err: e?.message }, "installed parse failed");
    return null;
  }
}

/** Every skill across all registered roots, user-root first. A root may carry
 *  a root-level SKILL.md (single-skill plugin) and/or `<child>/SKILL.md`
 *  entries (the user dir + multi-skill plugins); both shapes are scanned.
 *  Name collisions resolve to the earliest root, so user skills always win. */
export async function list(): Promise<InstalledSkill[]> {
  await ensureDir(SKILLS_DIR);
  const collected: InstalledSkill[] = [];
  for (const root of skillRoots) {
    if (!(await pathExists(root.dir))) continue;
    const rootMd = join(root.dir, "SKILL.md");
    if (await pathExists(rootMd)) {
      const s = await parseOne(root.dir, rootMd, root.origin, root.origin.split(":")[1] ?? root.origin);
      if (s) collected.push(s);
    }
    const entries = await readdir(root.dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const childMd = join(root.dir, entry.name, "SKILL.md");
      if (!(await pathExists(childMd))) continue;
      const s = await parseOne(join(root.dir, entry.name), childMd, root.origin, entry.name);
      if (s) collected.push(s);
    }
  }
  const seen = new Map<string, InstalledSkill>();
  for (const s of collected) if (!seen.has(s.name)) seen.set(s.name, s);
  return [...seen.values()];
}

export async function search(keyword: string): Promise<InstalledSkill[]> {
  const k = keyword.toLowerCase();
  return (await list()).filter(s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k));
}

export async function get(name: string): Promise<InstalledSkill | null> {
  return (await list()).find(s => s.name === name) ?? null;
}

export async function exists(name: string): Promise<boolean> {
  return pathExists(join(SKILLS_DIR, name, "SKILL.md"));
}

/** Check whether the local install is intact — directory present,
 *  SKILL.md present, frontmatter parses + validates, source metadata
 *  recorded. Used at startup so a corrupted skill is reinstalled instead
 *  of being silently fed to the agent. */
export async function verify(name: string): Promise<SkillIntegrity> {
  const issues: string[] = [];
  const skillDir = join(SKILLS_DIR, name);
  if (!(await pathExists(skillDir))) return { ok: false, name, issues: ["directory missing"] };
  const skillMd = join(skillDir, "SKILL.md");
  if (!(await pathExists(skillMd))) return { ok: false, name, issues: ["SKILL.md missing"] };
  try {
    const errs = validateSkillContent(await readFile(skillMd, "utf-8"));
    if (errs.length > 0) issues.push(`invalid frontmatter: ${errs.join("; ")}`);
  } catch (e: any) { issues.push(`unreadable: ${e?.message ?? e}`); }
  if (!(await pathExists(metadataFile(skillDir)))) issues.push("source metadata missing");
  return { ok: issues.length === 0, name, issues };
}

/** Verify every installed skill. Returns the per-skill integrity report. */
export async function verifyAll(): Promise<SkillIntegrity[]> {
  await ensureDir(SKILLS_DIR);
  const entries = await readdir(SKILLS_DIR, { withFileTypes: true });
  return Promise.all(
    entries
      .filter(e => e.isDirectory())
      .map(e => verify(e.name)),
  );
}

/** True when a downloaded file path would escape the install dir (path
 *  traversal — a hostile bundle writing `../../evil` outside the skill). */
function escapesInstallDir(dst: string, relPath: string): boolean {
  const target = resolve(dst, relPath);
  return target !== resolve(dst) && !target.startsWith(resolve(dst) + sep);
}

/** Install a skill by hub id (`anthropics/skills/pdf`, etc.). Returns
 *  the parsed SKILL.md so callers can confirm metadata post-install.
 *  `registryId` selects the source adapter (defaults to skills.sh);
 *  the adapter's `fetch` resolves the id into files. */
export async function install(hubId: string, registryId?: string): Promise<InstallResult> {
  // Derive the skill directory name from the id
  const name = hubId.split("/").pop();
  if (!name) return { ok: false, error: `invalid hub id "${hubId}"` };

  await ensureDir(SKILLS_DIR);
  const dst = join(SKILLS_DIR, name);
  if (await pathExists(dst)) return { ok: false, error: `Skill "${name}" is already installed. Uninstall first to overwrite.` };

  // Resolve the adapter and source (with correct baseUrl) from the registry
  const { resolveSkillAdapter, effectiveSources } = await import("@/services/plugins/registry.js");
  const sources = await effectiveSources("skill");
  const src = sources.find((s) => s.id === (registryId ?? "skills.sh"))
    ?? { id: registryId ?? "skills.sh", kind: "skill" as const, name: "", baseUrl: "", builtin: true };
  const adapter = await resolveSkillAdapter(src.id);
  let files: Array<{ path: string; contents: string }>;
  let source: string;
  try {
    const bundle = await adapter.fetch(hubId, src);
    files = bundle.files;
    source = bundle.source;
  } catch (e: any) { return { ok: false, error: `download failed: ${e?.message ?? e}` }; }
  if (files.length === 0) return { ok: false, error: `hub returned no files for "${hubId}"` };

  // Security gate (Hermes quarantine parity): reject a bundle that tries to
  // write outside the install dir or smuggle prompt-injection into SKILL.md.
  const quarantined: string[] = [];
  for (const f of files) {
    if (escapesInstallDir(dst, f.path)) quarantined.push(`${f.path} (path traversal)`);
    else if (f.path.toLowerCase().endsWith("skill.md") && scanForInjection(f.contents)) quarantined.push(`${f.path} (prompt-injection pattern)`);
  }
  if (quarantined.length) {
    log.warn({ skill: name, files: quarantined }, "install quarantined — refusing to write");
    return { ok: false, error: `skill bundle failed quarantine: ${quarantined.join("; ")}` };
  }

  await ensureDir(dst);
  for (const f of files) {
    const target = join(dst, f.path);
    await ensureDir(dirname(target));
    await writeFile(target, f.contents);
  }
  await writeFile(metadataFile(dst), JSON.stringify({ source, installedAt: Date.now() }, null, 2));
  const skill = await get(name);
  return skill ? { ok: true, skill } : { ok: false, error: "install completed but SKILL.md not found post-write" };
}

export async function uninstall(name: string): Promise<{ ok: boolean; error?: string }> {
  const p = join(SKILLS_DIR, name);
  if (!(await pathExists(p))) return { ok: false, error: `Skill "${name}" not installed.` };
  try { await rm(p, { recursive: true, force: true }); return { ok: true }; }
  catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
}

export async function update(name: string): Promise<InstallResult> {
  if (!await exists(name)) return { ok: false, error: `Skill "${name}" is not installed.` };
  // Resolve via unified search across all sources
  const { search: unifiedSearch } = await import("@/services/plugins/registry.js");
  const { results } = await unifiedSearch("skill", name);
  const hit = results.find(s => s.name === name) ?? results[0];
  if (!hit) return { ok: false, error: `Skill "${name}" not found in any source.` };
  await rm(join(SKILLS_DIR, name), { recursive: true, force: true });
  return install(hit.id, hit.registryId);
}

// ── Prompt loading ─────────────────────────────────────────────
export async function load(name: string, sessionId?: string): Promise<string | null> {
  // Disabled = treated as "not found" so the skill tool returns the
  // same error a deleted skill would — consistent with the user's
  // expectation that an off skill is invisible to the LLM.
  if ((await getDisabled()).has(name)) return null;
  const skill = await get(name);
  if (!skill) return null;
  // CC `getPromptForCommand` parity: the base-directory prefix + skill-scoped
  // placeholders are applied on load so bash-capable skills can reference
  // their bundled scripts.
  const prefix = skill.path ? `Base directory for this skill: ${skill.path}\n\n` : "";
  return `${prefix}${preprocessSkillContent(skill.body || "", skill.path, sessionId)}`;
}

/** Hermes skill-listing budget parity — the available-skills block in the
 *  system prompt is capped to ~1% of a 200k context (≈ 8k chars at 4
 *  chars/token). A listing past the budget is truncated so it can't crowd out
 *  the conversation; the per-skill body still loads in full via the skill
 *  tool. */
const SKILL_LISTING_BUDGET_CHARS = 8_000;

export async function loadAll(): Promise<string> {
  const disabled = await getDisabled();
  const skills = (await list()).filter((s) => !disabled.has(s.name));
  if (skills.length === 0) return "";
  const items = await Promise.all(skills.map(async (s) => ({
    content: await readFile(join(s.path, "SKILL.md"), "utf-8"),
    location: s.origin === "user" ? join("skills", s.name, "SKILL.md") : `${s.origin}/${s.name}/SKILL.md`,
  })));
  const raw = toPrompt(items);
  if (raw.length <= SKILL_LISTING_BUDGET_CHARS) return raw;
  return `${raw.slice(0, SKILL_LISTING_BUDGET_CHARS)}\n…[skill listing truncated to fit the context budget — use the skill tool to load a specific skill in full]`;
}

// ── Info ───────────────────────────────────────────────────────
export async function info(name: string): Promise<SkillInfo> {
  const installed = await get(name);
  const out: SkillInfo = { name, description: installed?.description ?? "", installed: !!installed, available: false };
  if (installed) {
    out.installedPath = installed.path;
    out.source = installed.source;
    out.integrity = await verify(name);
  }
  try {
    const { search: unifiedSearch } = await import("@/services/plugins/registry.js");
    const { results } = await unifiedSearch("skill", name);
    const hit = results.find(s => s.name === name);
    if (hit) {
      out.available = true;
      out.source ??= hit.source;
    }
  } catch { /* sources offline → installed info still useful */ }
  return out;
}

// ── Validation ─────────────────────────────────────────────────
export function validate(content: string): { valid: boolean; errors: string[] } {
  const errors = validateSkillContent(content);
  return { valid: errors.length === 0, errors };
}

// ── Default init ───────────────────────────────────────────────
/** Source we pre-install on a fresh machine. Anything new that lands in
 *  this repo upstream is picked up automatically — installSource walks
 *  the hub search result, so we never pin to a fixed skill list. */
const DEFAULT_SOURCE = "anthropics/skills";

/** Install every skill under a source repo (`<owner>/<repo>`).
 *  Discovers via unified search across all enabled sources, filters by
 *  source prefix, then concurrent installs. No hardcoded skill ids —
 *  new upstream skills appear automatically on the next call. */
export async function installSource(source: string): Promise<InstallResult[]> {
  const { search: unifiedSearch } = await import("@/services/plugins/registry.js");
  const { results } = await unifiedSearch("skill", source);
  const hits = results.filter(s => s.id.startsWith(source + "/"));
  const seen = new Set(hits.map(s => s.id));
  return Promise.all([...seen].map((id) => {
    const hit = hits.find(h => h.id === id);
    return install(id, hit?.registryId);
  }));
}

/** One-shot bootstrap: on a brand-new install (no skills on disk yet),
 *  fetch the full default source. Once the user has any skill present
 *  the directory is considered theirs to manage — use `skill install`
 *  / `installSource` to add more. Re-running on every startup would
 *  be wasted hub traffic and noisy logs. */
export async function initDefaultSkills(): Promise<void> {
  await ensureDir(SKILLS_DIR);
  if ((await readdir(SKILLS_DIR)).length > 0) return;
  log.info({ source: DEFAULT_SOURCE }, "first boot, installing default skills");
  const results = await installSource(DEFAULT_SOURCE);
  const ok = results.filter(r => r.ok).length;
  log.info({ installed: ok, failed: results.length - ok }, "default skills done");
}

/** One-shot migration: remove stale `plugin-*` skill copies left by the old
 *  materialisation. Pre-refactor, install copied each plugin skill/command into
 *  workspaces/skills/plugin-<p>[-<slug>|-cmd-<c>]/ with a sidecar whose
 *  `source` was `plugin:<p>[:...]`. Now the plugin dir IS the skill source
 *  (registered live), so a copy whose plugin is still installed is stale
 *  duplication; a copy whose plugin is gone is the only remaining artefact and
 *  is kept. Idempotent — removing a copy takes its sidecar with it, so re-runs
 *  find nothing. */
export async function migratePluginSkillCopies(): Promise<void> {
  if (!(await pathExists(SKILLS_DIR))) return;
  const removed: string[] = [];
  const kept: string[] = [];
  const entries = await readdir(SKILLS_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(SKILLS_DIR, entry.name);
    let source: string | undefined;
    try {
      source = (JSON.parse(await readFile(join(dir, ".skill-source.json"), "utf-8")) ?? {}).source;
    } catch { /* no sidecar → not a plugin copy */ }
    if (!source || !source.startsWith("plugin:")) continue;
    const pluginName = source.split(":")[1];
    if (!pluginName) continue;
    if (await pathExists(join(PLUGINS_DIR, pluginName))) {
      try { await rm(dir, { recursive: true, force: true }); removed.push(entry.name); }
      catch (e: any) { kept.push(`${entry.name} (rm failed: ${e?.message ?? e})`); }
    } else {
      kept.push(`${entry.name} (plugin "${pluginName}" uninstalled — orphan kept)`);
    }
  }
  if (removed.length || kept.length) {
    log.info({ removed, kept }, "migrated stale plugin skill copies");
  }
}
