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
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, renameSync, statSync } from "fs";
import { join, dirname } from "path";
import { parseSkillContent, validateSkillContent, toPrompt, type SkillProperties } from "@mcp-b/agent-skills";
import { getLuckyDir } from "@/config/index.js";
import { sourceBaseUrl } from "@/services/registry.js";
import logger, { type PhaseReporter } from "@/utils/logger.js";

const log = logger("skill");
const SKILLS_DIR = join(getLuckyDir(), "workspaces", "skills");
const SKILL_STATE_FILE = join(getLuckyDir(), "skills.json");
const TIMEOUT_MS = 30_000;

interface SkillState { disabled: string[] }
function readSkillState(): SkillState {
  try {
    if (!existsSync(SKILL_STATE_FILE)) return { disabled: [] };
    const parsed = JSON.parse(readFileSync(SKILL_STATE_FILE, "utf-8")) as { disabled?: string[] };
    return { disabled: Array.isArray(parsed.disabled) ? parsed.disabled : [] };
  } catch { return { disabled: [] }; }
}
function writeSkillState(s: SkillState): void {
  const dir = getLuckyDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // Atomic write via rename — same pattern as config/index.ts so a
  // half-written file can't leave the disabled set inconsistent.
  const tmp = SKILL_STATE_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, SKILL_STATE_FILE);
}

export function getDisabled(): Set<string> {
  return new Set(readSkillState().disabled);
}

export function setDisabled(name: string, enabled: boolean): void {
  const cur = readSkillState().disabled;
  const next = enabled ? cur.filter((n) => n !== name) : cur.includes(name) ? cur : [...cur, name];
  if (next.length === cur.length && next.every((n, i) => n === cur[i])) return;
  writeSkillState({ disabled: next });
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
export async function searchHub(query: string, baseUrl: string = sourceBaseUrl("skills.sh")): Promise<HubSkill[]> {
  if (query.trim().length < 2) return [];
  const j = await hubGet<{ skills: HubSkill[] }>(`/api/search?q=${encodeURIComponent(query.trim())}`, baseUrl);
  return j.skills ?? [];
}

/** Resolve a hub id `owner/repo/slug` into its files. Throws on network
 *  or HTTP failure so the caller can decide whether to surface the error. */
export async function downloadHub(id: string, baseUrl: string = sourceBaseUrl("skills.sh")): Promise<Array<{ path: string; contents: string }>> {
  const parts = id.split("/");
  if (parts.length !== 3) throw new Error(`invalid hub id "${id}" (expected owner/repo/slug)`);
  const [owner, repo, slug] = parts;
  const j = await hubGet<HubDownload>(`/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`, baseUrl);
  return j.files ?? [];
}

// ── Local install ──────────────────────────────────────────────
function ensureDir(p: string) { if (!existsSync(p)) mkdirSync(p, { recursive: true }); }
const metadataFile = (skillDir: string) => join(skillDir, ".skill-source.json");
function readSourceMeta(skillDir: string): { source: string; installedAt?: number } {
  try { return JSON.parse(readFileSync(metadataFile(skillDir), "utf-8")); }
  catch { return { source: "local" }; }
}

export async function list(): Promise<InstalledSkill[]> {
  ensureDir(SKILLS_DIR);
  const out: InstalledSkill[] = [];
  for (const entry of readdirSync(SKILLS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillDir = join(SKILLS_DIR, entry.name);
    const skillMd = join(skillDir, "SKILL.md");
    if (!existsSync(skillMd)) continue;
    try {
      const content = readFileSync(skillMd, "utf-8");
      const { properties, body } = parseSkillContent(content);
      // The install() flow writes a sidecar metadata file with
      // the hub id + the wall-clock install time. Read it so the
      // renderer's installed list has a real "installed N days
      // ago" timestamp; the file is missing for very old installs
      // (pre-2026) — fall back to the directory mtime so we
      // still get a sensible number; 0 if even that fails.
      const meta = readSourceMeta(skillDir);
      let installedAt: number = meta.installedAt ?? 0;
      if (!installedAt) try { installedAt = statSync(skillDir).mtimeMs; } catch { /* leave 0 */ }
      out.push({
        name: properties.name || entry.name,
        description: properties.description || "",
        source: meta.source,
        path: skillDir,
        installedAt,
        properties,
        body,
      });
    } catch (e: any) {
      log.warn({ skill: entry.name, err: e?.message }, "installed parse failed");
    }
  }
  return out;
}

export async function search(keyword: string): Promise<InstalledSkill[]> {
  const k = keyword.toLowerCase();
  return (await list()).filter(s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k));
}

export async function get(name: string): Promise<InstalledSkill | null> {
  return (await list()).find(s => s.name === name) ?? null;
}

export async function exists(name: string): Promise<boolean> {
  return existsSync(join(SKILLS_DIR, name, "SKILL.md"));
}

/** Check whether the local install is intact — directory present,
 *  SKILL.md present, frontmatter parses + validates, source metadata
 *  recorded. Used at startup so a corrupted skill is reinstalled instead
 *  of being silently fed to the agent. */
export async function verify(name: string): Promise<SkillIntegrity> {
  const issues: string[] = [];
  const skillDir = join(SKILLS_DIR, name);
  if (!existsSync(skillDir)) return { ok: false, name, issues: ["directory missing"] };
  const skillMd = join(skillDir, "SKILL.md");
  if (!existsSync(skillMd)) return { ok: false, name, issues: ["SKILL.md missing"] };
  try {
    const errs = validateSkillContent(readFileSync(skillMd, "utf-8"));
    if (errs.length > 0) issues.push(`invalid frontmatter: ${errs.join("; ")}`);
  } catch (e: any) { issues.push(`unreadable: ${e?.message ?? e}`); }
  if (!existsSync(metadataFile(skillDir))) issues.push("source metadata missing");
  return { ok: issues.length === 0, name, issues };
}

/** Verify every installed skill. Returns the per-skill integrity report. */
export async function verifyAll(): Promise<SkillIntegrity[]> {
  ensureDir(SKILLS_DIR);
  return Promise.all(
    readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => verify(e.name)),
  );
}

/** Install a skill by hub id (`anthropics/skills/pdf`, etc.). Returns
 *  the parsed SKILL.md so callers can confirm metadata post-install.
 *  `registryId` picks which skills.sh-compatible hub to download from
 *  (defaults to the configured skills.sh source). */
export async function install(hubId: string, registryId?: string): Promise<InstallResult> {
  const parts = hubId.split("/");
  if (parts.length !== 3) return { ok: false, error: `invalid hub id "${hubId}" (expected owner/repo/slug)` };
  const name = parts[2];

  ensureDir(SKILLS_DIR);
  const dst = join(SKILLS_DIR, name);
  if (existsSync(dst)) return { ok: false, error: `Skill "${name}" is already installed. Uninstall first to overwrite.` };

  const baseUrl = sourceBaseUrl(registryId ?? "skills.sh");
  let files: Array<{ path: string; contents: string }>;
  try { files = await downloadHub(hubId, baseUrl); }
  catch (e: any) { return { ok: false, error: `download failed: ${e?.message ?? e}` }; }
  if (files.length === 0) return { ok: false, error: `hub returned no files for "${hubId}"` };

  ensureDir(dst);
  for (const f of files) {
    const target = join(dst, f.path);
    ensureDir(dirname(target));
    writeFileSync(target, f.contents);
  }
  writeFileSync(metadataFile(dst), JSON.stringify({ source: parts.slice(0, 2).join("/"), installedAt: Date.now() }, null, 2));
  const skill = await get(name);
  return skill ? { ok: true, skill } : { ok: false, error: "install completed but SKILL.md not found post-write" };
}

export async function uninstall(name: string): Promise<{ ok: boolean; error?: string }> {
  const p = join(SKILLS_DIR, name);
  if (!existsSync(p)) return { ok: false, error: `Skill "${name}" not installed.` };
  try { rmSync(p, { recursive: true, force: true }); return { ok: true }; }
  catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
}

export async function update(name: string): Promise<InstallResult> {
  if (!await exists(name)) return { ok: false, error: `Skill "${name}" is not installed.` };
  // Resolve the hub id by searching; pick the first exact name match.
  const matches = await searchHub(name);
  const hit = matches.find(s => s.skillId === name) ?? matches[0];
  if (!hit) return { ok: false, error: `Skill "${name}" not found in hub.` };
  rmSync(join(SKILLS_DIR, name), { recursive: true, force: true });
  return install(hit.id);
}

// ── Prompt loading ─────────────────────────────────────────────
export async function load(name: string): Promise<string | null> {
  // Disabled = treated as "not found" so the skill tool returns the
  // same error a deleted skill would — consistent with the user's
  // expectation that an off skill is invisible to the LLM.
  if (getDisabled().has(name)) return null;
  const skill = await get(name);
  if (!skill) return null;
  // get() already populated `body` via list() → parseSkillContent, so the
  // SKILL.md markdown body is in memory. Returning it as-is lets the LLM
  // follow the skill's actual workflow; the metadata-only <available_skills>
  // block (what `toPrompt` would emit for a single entry) is already in the
  // system prompt and adds nothing on top.
  return skill.body || null;
}

export async function loadAll(): Promise<string> {
  const disabled = getDisabled();
  const skills = (await list()).filter((s) => !disabled.has(s.name));
  if (skills.length === 0) return "";
  return toPrompt(skills.map(s => ({
    content: readFileSync(join(s.path, "SKILL.md"), "utf-8"),
    location: join("skills", s.name, "SKILL.md"),
  })));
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
    const matches = await searchHub(name);
    const hit = matches.find(s => s.skillId === name);
    if (hit) {
      out.available = true;
      out.source ??= hit.source;
    }
  } catch { /* hub offline → installed info still useful */ }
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
 *  Discovers via skills.sh search, filters by source prefix, then
 *  concurrent installs. No hardcoded skill ids — new upstream skills
 *  appear automatically on the next call. */
export async function installSource(source: string, reporter?: PhaseReporter): Promise<InstallResult[]> {
  const hits = await searchHub(source);
  const ids = [...new Set(hits.filter(s => s.id.startsWith(source + "/")).map(s => s.id))];
  const subIds = new Map<string, number>();
  if (reporter) for (const id of ids) subIds.set(id, reporter(id.split("/").slice(1).join("/")));
  const results = await Promise.all(ids.map(async (id) => {
    const r = await install(id);
    const subId = subIds.get(id);
    if (subId !== undefined && reporter) {
      if (r.ok) reporter.ok(subId, "installed");
      else reporter.fail(subId, r.error);
    }
    return r;
  }));
  return results;
}

/** One-shot bootstrap: on a brand-new install (no skills on disk yet),
 *  fetch the full default source. Once the user has any skill present
 *  the directory is considered theirs to manage — use `skill install`
 *  / `installSource` to add more. Re-running on every startup would
 *  be wasted hub traffic and noisy logs. */
export async function initDefaultSkills(reporter?: PhaseReporter): Promise<void> {
  ensureDir(SKILLS_DIR);
  if (readdirSync(SKILLS_DIR).length > 0) return;
  log.info({ source: DEFAULT_SOURCE }, "first boot, installing default skills");
  const results = await installSource(DEFAULT_SOURCE, reporter);
  const ok = results.filter(r => r.ok).length;
  log.info({ installed: ok, failed: results.length - ok }, "default skills done");
  if (reporter) {
    const failed = results.length - ok;
    const sum = failed > 0 ? `${ok} installed, ${failed} failed` : `${ok} installed`;
    reporter.summary(sum);
  }
}