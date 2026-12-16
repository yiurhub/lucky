import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Skill hub, installation, and on-disk store.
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
 * A SKILL.md is parsed by dsh's own rules (see `frontmatter.ts`). This package
 * owns the hub round-trip and the on-disk store; the engine-facing seam that
 * publishes these rows as `ctx.skillStore` lives in the lucky-skill plugin.
 */
import { mkdir, readFile, writeFile, readdir, stat, rm, access, rename } from 'node:fs/promises'
import { join, dirname, resolve, sep } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import {
  invocationDisabled,
  parseSkillFrontmatter,
  parseSkillLenient,
} from './frontmatter.js'
import { getLuckyDir } from '@lucky/home-paths'
import { appAsset } from '@lucky/util-core/app-paths.js'
import { hasInjectionPattern as scanForInjection } from '@lucky/util-core/scan.js'
import { sourceBaseUrl } from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'

const log = logger('skill')
/** Canonical user-installed skills root - the only root the hub
 *  install/uninstall path touches. */
export const USER_SKILLS_DIR = join(getLuckyDir(), 'skills')
/** The skills lucky's own tree carries, at dsh's project-agents location above
 *  the app package — mounted beside `~/.lucky/skills` as a second root, so a
 *  skill the tree ships reaches every session whichever workspace that session
 *  runs in (dsh resolves its own project-agents root against the session's
 *  workspace, which is never lucky's tree). Absent when no app package sits
 *  above the process entry: a script or a test reading this store is not a
 *  deployment and carries no skills. */
function projectSkillsDir(): string | undefined {
  try {
    return appAsset(join('.agents', 'skills'))
  } catch {
    return undefined
  }
}
export const PROJECT_SKILLS_DIR = projectSkillsDir()
// Internal alias so the local references in this file stay short.
const SKILLS_DIR = USER_SKILLS_DIR
const TIMEOUT_MS = 30_000

/** A skill's directory name must be one path segment — hub ids and API names
 *  are untrusted input, and the store joins the name under SKILLS_DIR for
 *  writes and recursive deletes. */
function isSafeSkillName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (/[\\/:\x00-\x1f]/.test(name)) return false
  return name === name.trim() && !name.endsWith('.')
}

async function writeAtomicText(file: string, contents: string): Promise<void> {
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
  await writeFile(tmp, contents)
  try {
    await rename(tmp, file)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
      await writeFile(file, contents)
      await rm(tmp, { force: true }).catch(() => undefined)
      return
    }
    await rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

/** Switch one installed skill off or on by rewriting its own frontmatter —
 *  the body and every other key are preserved. The provider watches the root,
 *  so the catalog follows without a push. */
export async function setDisabled(name: string, enabled: boolean): Promise<void> {
  const installed = await get(name)
  if (!installed) return
  const file = join(installed.path, 'SKILL.md')
  const { data, body } = parseSkillFrontmatter(await readFile(file, 'utf-8'))
  // A file with no frontmatter gets one carrying the fields dsh requires, or
  // the rewrite would turn a usable skill into one the provider skips.
  const next: Record<string, unknown> = data ?? { name: installed.name, description: installed.description }
  next.name ??= installed.name
  next.description ??= installed.description
  if (enabled) delete next['disable-model-invocation']
  else next['disable-model-invocation'] = true
  await writeAtomicText(file, `---\n${stringifyYaml(next)}---\n\n${body}\n`)
}

// ── Types ──────────────────────────────────────────────────────
export interface HubSkill {
  /** "anthropics/skills/pdf" — pass straight back to install() */
  id: string
  skillId: string
  name: string
  /** repo owner/name, e.g. "anthropics/skills" */
  source: string
  installs: number
}

export interface InstalledSkill {
  name: string
  description: string
  source: string
  /** Which root contributed this skill (always "user" now); flows to the
   *  API + prompt. */
  origin: string
  path: string
  /** Wall-clock time of install (ms since epoch), read from
   *  the per-skill `.skill-source.json` sidecar; falls back to
   *  the skill directory's mtime for legacy installs. */
  installedAt: number
  properties: { name: string; description: string }
  /** Whether the skill's own frontmatter leaves model invocation on. */
  enabled: boolean
  body: string
}

export interface InstallResult {
  ok: boolean
  skill?: InstalledSkill
  error?: string
}

// ── HTTP helper ────────────────────────────────────────────────
// The hub base URL is resolved per-call from the registry layer (default
// skills.sh; overridable via registries.json) so install/search can target any
// skills.sh-compatible mirror, not a hardcoded host.
async function hubGet<T>(path: string, baseUrl: string): Promise<T> {
  const c = new AbortController()
  const t = setTimeout(() => { c.abort() }, TIMEOUT_MS)
  try {
    const res = await fetch(`${baseUrl}${path}`, { signal: c.signal })
    if (!res.ok) throw new Error(`hub HTTP ${res.status} ${res.statusText}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(t)
  }
}

// ── Hub: search + download ─────────────────────────────────────
/** The hub's download payload. Read blind from the response body, so the array
 *  is optional: a body that omits it yields no files rather than throwing. */
interface HubDownload {
  files?: Array<{ path: string; contents: string }>
}

/** Search a skills.sh-compatible registry. The hub returns matches ranked by
 *  installs; empty query is a no-op (hub rejects it anyway). `baseUrl` defaults
 *  to the configured skills.sh source. Multi-source aggregation lives in
 *  @/services/registry.ts; this is the single-hub primitive. */
export async function searchHub(query: string, baseUrl?: string): Promise<HubSkill[]> {
  if (query.trim().length < 2) return []
  const url = baseUrl ?? (await sourceBaseUrl('skills.sh'))
  const j = await hubGet<{ skills?: HubSkill[] }>(`/api/search?q=${encodeURIComponent(query.trim())}`, url)
  return j.skills ?? []
}

/** Resolve a hub id `owner/repo/slug` into its files. Throws on network
 *  or HTTP failure so the caller can decide whether to surface the error. */
export async function downloadHub(id: string, baseUrl?: string): Promise<Array<{ path: string; contents: string }>> {
  const parts = id.split('/')
  if (parts.length !== 3) throw new Error(`invalid hub id "${id}" (expected owner/repo/slug)`)
  const [owner, repo, slug] = parts
  const url = baseUrl ?? (await sourceBaseUrl('skills.sh'))
  const j = await hubGet<HubDownload>(
    `/api/download/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(slug)}`,
    url,
  )
  return j.files ?? []
}

// ── Local install ──────────────────────────────────────────────
async function ensureDir(p: string): Promise<void> {
  await mkdir(p, { recursive: true })
}
async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}
const metadataFile = (skillDir: string) => join(skillDir, '.skill-source.json')
async function readSourceMeta(skillDir: string): Promise<{ source: string; installedAt?: number }> {
  try {
    return JSON.parse(await readFile(metadataFile(skillDir), 'utf-8')) as { source: string; installedAt?: number }
  } catch {
    return { source: 'local' }
  }
}

interface SkillRoot {
  origin: string
  dir: string
}
const skillRoots: SkillRoot[] = [{ origin: 'user', dir: USER_SKILLS_DIR }]

/** CC `getPromptForCommand` preprocessing (loadSkillsDir.ts:344-398): prepend
 *  the skill's base directory so bash-capable skills can reference bundled
 *  scripts, and expand the two skill-scoped placeholders CC/Hermes guarantee
 *  (${CLAUDE_SKILL_DIR} → the skill's own dir, forward-slashed on Windows;
 *  ${CLAUDE_SESSION_ID} → the active session). Skills that depend on these
 *  (pdf/docx/xlsx wrappers invoking bundled scripts) currently break in lucky
 *  because neither is substituted. */
export function preprocessSkillContent(content: string, skillDir?: string, sessionId?: string): string {
  let out = content
  if (skillDir) {
    const dir = process.platform === 'win32' ? skillDir.replace(/\\/g, '/') : skillDir
    out = out.replace(/\$\{CLAUDE_SKILL_DIR\}/g, dir)
  }
  if (sessionId) out = out.replace(/\$\{CLAUDE_SESSION_ID\}/g, sessionId)
  return out
}

/** Parse one SKILL.md into an InstalledSkill tagged with its origin. Shared by
 *  the root-level and per-child scan paths of {@link list}. */
async function parseOne(
  skillDir: string,
  skillMd: string,
  origin: string,
  fallbackName: string,
): Promise<InstalledSkill | null> {
  try {
    const content = await readFile(skillMd, 'utf-8')
    const { name, description, body, data } = parseSkillLenient(content, fallbackName)
    // install() writes a sidecar with the hub id + wall-clock time; plugin
    // skills have none, so installedAt falls back to the dir mtime.
    const meta = await readSourceMeta(skillDir)
    let installedAt: number = meta.installedAt ?? 0
    if (!installedAt) {
      try {
        installedAt = (await stat(skillDir)).mtimeMs
      } catch {
        /* leave 0 */
      }
    }
    return {
      name,
      description,
      source: meta.source,
      origin,
      path: skillDir,
      installedAt,
      properties: { name, description },
      enabled: !invocationDisabled(data),
      body,
    }
  } catch (e) {
    log.warn({ skill: fallbackName, err: errorMessage(e) }, 'installed parse failed')
    return null
  }
}

/** Every skill across all registered roots. A root may carry a root-level
 *  SKILL.md and/or `<child>/SKILL.md` entries; both shapes are scanned.
 *  Name collisions resolve to the earliest root, so user skills always win. */
export async function list(): Promise<InstalledSkill[]> {
  await ensureDir(SKILLS_DIR)
  const collected: InstalledSkill[] = []
  for (const root of skillRoots) {
    if (!(await pathExists(root.dir))) continue
    const rootMd = join(root.dir, 'SKILL.md')
    if (await pathExists(rootMd)) {
      const s = await parseOne(root.dir, rootMd, root.origin, root.origin.split(':')[1] ?? root.origin)
      if (s) collected.push(s)
    }
    const entries = await readdir(root.dir, { withFileTypes: true })
    // One directory per skill: read them together instead of paying a
    // filesystem round-trip per skill in series.
    const children = await Promise.all(entries.map(async (entry): Promise<InstalledSkill | null> => {
      if (!entry.isDirectory()) return null
      const childMd = join(root.dir, entry.name, 'SKILL.md')
      if (!(await pathExists(childMd))) return null
      return parseOne(join(root.dir, entry.name), childMd, root.origin, entry.name)
    }))
    for (const child of children) if (child) collected.push(child)
  }
  const seen = new Map<string, InstalledSkill>()
  for (const s of collected) if (!seen.has(s.name)) seen.set(s.name, s)
  const rows = [...seen.values()]
  return rows
}

export async function search(keyword: string): Promise<InstalledSkill[]> {
  const k = keyword.toLowerCase()
  return (await list()).filter(s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k))
}

export async function get(name: string): Promise<InstalledSkill | null> {
  return (await list()).find(s => s.name === name) ?? null
}

export async function exists(name: string): Promise<boolean> {
  if (!isSafeSkillName(name)) return false
  return pathExists(join(SKILLS_DIR, name, 'SKILL.md'))
}

/** True when a downloaded file path would escape the install dir (path
 *  traversal — a hostile bundle writing outside the skill directory). */
function escapesInstallDir(dst: string, relPath: string): boolean {
  const target = resolve(dst, relPath)
  return target !== resolve(dst) && !target.startsWith(resolve(dst) + sep)
}

/** Reject a bundle that would write outside the install dir or smuggle prompt
 *  injection into SKILL.md. The authoritative gate every install path runs
 *  before a byte lands; throws with the refusal message. */
function quarantineBundle(name: string, files: Array<{ path: string; contents: string }>): void {
  const dst = join(SKILLS_DIR, name)
  const quarantined: string[] = []
  for (const f of files) {
    if (escapesInstallDir(dst, f.path)) quarantined.push(`${f.path} (path traversal)`)
    else if (f.path.toLowerCase().endsWith('skill.md') && scanForInjection(f.contents)) {
      quarantined.push(`${f.path} (prompt-injection pattern)`)
    }
  }
  if (quarantined.length) {
    log.warn({ skill: name, files: quarantined }, 'install quarantined — refusing to write')
    throw new Error(`skill bundle failed quarantine: ${quarantined.join('; ')}`)
  }
}

/** One already-quarantined bundle resolved through a source adapter. */
export interface FetchedSkillBundle {
  name: string
  files: Array<{ path: string; contents: string }>
  source: string
}

/** Resolve a hub id through its source adapter and quarantine the result. The
 *  authoritative fetch and security gate for every install: a store adapter
 *  only ever receives files this returned. */
export async function fetchSkillBundle(hubId: string, registryId?: string): Promise<FetchedSkillBundle> {
  const name = hubId.split('/').pop()
  if (!name || !isSafeSkillName(name)) throw new Error(`invalid hub id "${hubId}"`)
  // Resolve the adapter and source (with correct baseUrl) from the registry
  const { resolveSkillAdapter, effectiveSources } = await import('@lucky/registry')
  const sources = await effectiveSources('skill')
  const src = sources.find(s => s.id === (registryId ?? 'skills.sh')) ?? {
    id: registryId ?? 'skills.sh',
    kind: 'skill' as const,
    name: '',
    baseUrl: '',
    builtin: true,
  }
  const adapter = await resolveSkillAdapter(src)
  let bundle: { files: Array<{ path: string; contents: string }>; source: string }
  try {
    bundle = await adapter.fetch(hubId, src)
  } catch (e) {
    throw new Error(`download failed: ${errorMessage(e)}`)
  }
  if (bundle.files.length === 0) throw new Error(`hub returned no files for "${hubId}"`)
  quarantineBundle(name, bundle.files)
  return { name, files: bundle.files, source: bundle.source }
}

/** Write one bundle into a staging directory first, quarantine, then move it
 *  into place (replacing the old directory for updates while keeping a
 *  rollback copy). Returns the refusal message, or null when committed. */
async function writeBundleToStore(
  name: string,
  files: Array<{ path: string; contents: string }>,
  source: string,
  replace: boolean,
): Promise<string | null> {
  if (!isSafeSkillName(name)) return `Invalid skill name "${name}".`
  await ensureDir(SKILLS_DIR)
  const dst = join(SKILLS_DIR, name)
  if (!replace && await pathExists(dst)) {
    return `Skill "${name}" is already installed. Uninstall first to overwrite.`
  }
  try {
    quarantineBundle(name, files)
  } catch (e) {
    return errorMessage(e)
  }
  const suffix = `${process.pid}-${Date.now()}`
  const stage = join(SKILLS_DIR, `.${name}.stage-${suffix}`)
  try {
    await ensureDir(stage)
    for (const f of files) {
      const target = join(stage, f.path)
      await ensureDir(dirname(target))
      await writeFile(target, f.contents)
    }
    await writeFile(metadataFile(stage), JSON.stringify({ source, installedAt: Date.now() }, null, 2))
    if (!replace) {
      if (await pathExists(dst)) {
        return `Skill "${name}" is already installed. Uninstall first to overwrite.`
      }
      await rename(stage, dst)
      return null
    }
    const backup = join(SKILLS_DIR, `.${name}.old-${suffix}`)
    const hadOld = await pathExists(dst)
    if (hadOld) await rename(dst, backup)
    try {
      await rename(stage, dst)
    } catch (e) {
      if (hadOld) await rename(backup, dst).catch(() => undefined)
      throw e
    }
    if (hadOld) await rm(backup, { recursive: true, force: true }).catch(() => undefined)
    return null
  } catch (e) {
    return errorMessage(e)
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function writeSkillBundle(
  name: string,
  files: Array<{ path: string; contents: string }>,
  source: string,
): Promise<string | null> {
  return writeBundleToStore(name, files, source, false)
}

/** Final write of one quarantined bundle. The default lands it in lucky's own
 *  store; an engine adapter passes its store's writer so one fetch and one
 *  security gate serve every backend. */
export type SkillBundleWriter = (
  name: string,
  files: Array<{ path: string; contents: string }>,
  source: string,
) => Promise<void>

async function writeLocalBundle(name: string, files: Array<{ path: string; contents: string }>, source: string): Promise<void> {
  const refused = await writeSkillBundle(name, files, source)
  if (refused) throw new Error(refused)
}

/** Install a skill by hub id (`anthropics/skills/pdf`, etc.). `registryId`
 *  selects the source adapter (defaults to skills.sh); `write` is the store
 *  seam the quarantined bundle lands in, defaulting to lucky's own store.
 *  Returns the parsed SKILL.md so callers can confirm metadata post-install. */
export async function install(
  hubId: string,
  registryId?: string,
  write: SkillBundleWriter = writeLocalBundle,
): Promise<InstallResult> {
  // Derive the skill directory name from the id
  const name = hubId.split('/').pop()
  if (!name || !isSafeSkillName(name)) return { ok: false, error: `invalid hub id "${hubId}"` }

  // Refuse an existing directory before the hub round-trip.
  if (await pathExists(join(SKILLS_DIR, name))) {
    return { ok: false, error: `Skill "${name}" is already installed. Uninstall first to overwrite.` }
  }

  let bundle: FetchedSkillBundle
  try {
    bundle = await fetchSkillBundle(hubId, registryId)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  try {
    await write(bundle.name, bundle.files, bundle.source)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  const skill = await get(name)
  return skill ? { ok: true, skill } : { ok: false, error: 'install completed but SKILL.md not found post-write' }
}

export async function uninstall(name: string): Promise<{ ok: boolean; error?: string }> {
  if (!isSafeSkillName(name)) return { ok: false, error: `Invalid skill name "${name}".` }
  const p = join(SKILLS_DIR, name)
  if (!(await pathExists(p))) return { ok: false, error: `Skill "${name}" not installed.` }
  try {
    await rm(p, { recursive: true, force: true })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}

export async function update(name: string): Promise<InstallResult> {
  if (!isSafeSkillName(name)) return { ok: false, error: `Invalid skill name "${name}".` }
  if (!(await exists(name))) return { ok: false, error: `Skill "${name}" is not installed.` }
  // Resolve via unified search across all sources
  const { search: unifiedSearch } = await import('@lucky/registry')
  const { results } = await unifiedSearch('skill', name)
  const hit = results.find(s => s.name === name) ?? results.at(0)
  if (!hit) return { ok: false, error: `Skill "${name}" not found in any source.` }
  let bundle: FetchedSkillBundle
  try {
    bundle = await fetchSkillBundle(hit.id, hit.registryId)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  const refused = await writeBundleToStore(bundle.name, bundle.files, bundle.source, true)
  if (refused) return { ok: false, error: refused }
  if (bundle.name !== name) await rm(join(SKILLS_DIR, name), { recursive: true, force: true }).catch(() => undefined)
  const skill = await get(bundle.name)
  return skill ? { ok: true, skill } : { ok: false, error: 'update completed but SKILL.md not found post-write' }
}

// ── Default init ───────────────────────────────────────────────
/** Source we pre-install on a fresh machine. Anything new that lands in
 *  this repo upstream is picked up automatically — installSource walks
 *  the hub search result, so we never pin to a fixed skill list. */
const DEFAULT_SOURCE = 'anthropics/skills'

/** Install every skill under a source repo (`<owner>/<repo>`).
 *  Discovers via unified search across all enabled sources, filters by
 *  source prefix, then concurrent installs. No hardcoded skill ids —
 *  new upstream skills appear automatically on the next call. */
export async function installSource(source: string, write?: SkillBundleWriter): Promise<InstallResult[]> {
  const { search: unifiedSearch } = await import('@lucky/registry')
  const { results } = await unifiedSearch('skill', source)
  const hits = results.filter(s => s.id.startsWith(`${source}/`))
  const seen = new Set(hits.map(s => s.id))
  return Promise.all(
    [...seen].map((id) => {
      const hit = hits.find(h => h.id === id)
      return install(id, hit?.registryId, write)
    }),
  )
}

/** One-shot bootstrap: on a brand-new install (no skills on disk yet),
 *  fetch the full default source. Once the user has any skill present
 *  the directory is considered theirs to manage — use `skill install`
 *  / `installSource` to add more. Re-running on every startup would
 *  be wasted hub traffic and noisy logs. */
export async function initDefaultSkills(): Promise<void> {
  await ensureDir(SKILLS_DIR)
  if ((await readdir(SKILLS_DIR)).length > 0) return
  log.info({ source: DEFAULT_SOURCE }, 'first boot, installing default skills')
  const results = await installSource(DEFAULT_SOURCE)
  const ok = results.filter(r => r.ok).length
  log.info({ installed: ok, failed: results.length - ok }, 'default skills done')
}
