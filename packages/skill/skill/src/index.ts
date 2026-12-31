import { errorMessage } from '@lucky/util-core/errors.js'
/**
 * Skill hub and quarantine.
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
 * file contents straight as JSON.
 *
 * This package owns the hub round-trip, the two roots lucky registers with the
 * agent's skill layer, and the authoritative install quarantine. Discovering,
 * parsing, toggling and removing installed skills belongs to the agent layer's
 * skill service (`AgentSkillStoreService`, implemented by each agent adapter —
 * dsh's lives in `@lucky/dsh-skill`); the final write calls that seam's
 * `install()`.
 */
import { createHash } from 'node:crypto'
import { access, mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import type { AgentSkillOrigin, AgentSkillRow, AgentSkillStoreService } from '@lucky/agent-contract'
import { getLuckyDir } from '@lucky/home-paths'
import { appAsset } from '@lucky/util-core/app-paths.js'
import { hasInjectionPattern as scanForInjection } from '@lucky/util-core/scan.js'
import { effectiveSources, resolveSkillAdapter, sourceBaseUrl } from '@lucky/registry'
import logger from '@lucky/util-core/logger.js'
import { parseSkillFrontmatter } from './frontmatter.js'

const log = logger('skill')
/** Canonical user-installed skills root — the only root the hub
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
const SEARCH_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 120_000
const HUB_RETRIES = 1

/** A skill's directory name must be one path segment — hub ids and API names
 *  are untrusted input, and the store joins the name under SKILLS_DIR for
 *  writes and recursive deletes. */
function isSafeSkillName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (/[\\/:\x00-\x1f]/.test(name)) return false
  return name === name.trim() && !name.endsWith('.')
}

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

export interface InstallResult {
  ok: boolean
  name?: string
  error?: string
}

// ── HTTP helper ────────────────────────────────────────────────
// The hub base URL is resolved per-call from the registry layer (default
// skills.sh; overridable via registries.json) so install/search can target any
// skills.sh-compatible mirror, not a hardcoded host.
function isRetryableHubError(e: unknown): boolean {
  const name = typeof e === 'object' && e !== null ? (e as { name?: unknown }).name : undefined
  if (name === 'AbortError' || name === 'TimeoutError') return true
  return e instanceof TypeError
}

async function hubGet<T>(path: string, baseUrl: string, timeoutMs: number): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt <= HUB_RETRIES; attempt++) {
    const c = new AbortController()
    const t = setTimeout(() => { c.abort() }, timeoutMs)
    try {
      const res = await fetch(`${baseUrl}${path}`, { signal: c.signal })
      if (!res.ok) throw new Error(`hub HTTP ${res.status} ${res.statusText}`)
      return (await res.json()) as T
    } catch (e) {
      lastError = e
      if (attempt === HUB_RETRIES || !isRetryableHubError(e)) throw e
    } finally {
      clearTimeout(t)
    }
  }
  throw lastError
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
 *  @lucky/registry; this is the single-hub primitive. */
export async function searchHub(query: string, baseUrl?: string): Promise<HubSkill[]> {
  if (query.trim().length < 2) return []
  const url = baseUrl ?? (await sourceBaseUrl('skills.sh'))
  const j = await hubGet<{ skills?: HubSkill[] }>(`/api/search?q=${encodeURIComponent(query.trim())}`, url, SEARCH_TIMEOUT_MS)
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
    DOWNLOAD_TIMEOUT_MS,
  )
  return j.files ?? []
}

// ── Fetch + quarantine ─────────────────────────────────────────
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
  registryId: string
}

/** Resolve a hub id through its source adapter and quarantine the result. The
 *  authoritative fetch and security gate for every install: a store adapter
 *  only ever receives files this returned. */
export async function fetchSkillBundle(hubId: string, registryId?: string): Promise<FetchedSkillBundle> {
  const name = hubId.split('/').pop()
  if (!name || !isSafeSkillName(name)) throw new Error(`invalid hub id "${hubId}"`)
  // Resolve the adapter and source (with correct baseUrl) from the registry
  const sources = await effectiveSources('skill')
  const src = sources.find(s => s.id === (registryId ?? 'skills.sh'))
  if (!src) throw new Error(`skill source "${registryId ?? 'skills.sh'}" is not enabled`)
  const adapter = await resolveSkillAdapter(src)
  let bundle: { files: Array<{ path: string; contents: string }>; source: string }
  try {
    bundle = await adapter.fetch(hubId, src)
  } catch (e) {
    throw new Error(`download failed: ${errorMessage(e)}`)
  }
  if (bundle.files.length === 0) throw new Error(`hub returned no files for "${hubId}"`)
  quarantineBundle(name, bundle.files)
  return { name, files: bundle.files, source: bundle.source, registryId: src.id }
}

/** Install a skill by hub id (`anthropics/skills/pdf`, etc.). `registryId`
 *  selects the source adapter (defaults to skills.sh); `store` is the agent
 *  contract's skill store seam the quarantined bundle lands in. */
export async function install(
  hubId: string,
  registryId: string | undefined,
  store: AgentSkillStoreService,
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
    await store.install(bundle.name, bundle.files, bundle.source, { id: hubId, registryId: bundle.registryId })
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  return { ok: true, name: bundle.name }
}

// ── Update detection ──────────────────────────────────────────
/** Normalize a bundle path to forward slashes for digest comparison. */
function normalizeSkillPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

/** Canonical SKILL.md content: frontmatter keys sorted, `disable-model-invocation`
 *  dropped (the toggle rewrites it locally and is not upstream content). */
function canonicalSkillMd(content: string): string {
  const { data, body } = parseSkillFrontmatter(content)
  if (!data) return content.replace(/\r\n/g, '\n')
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(data).sort()) {
    if (key !== 'disable-model-invocation') rest[key] = data[key]
  }
  return `---\n${stringifyYaml(rest)}---\n${body.replace(/\r\n/g, '\n')}`
}

function digestSkillEntries(entries: Array<{ path: string; data: Buffer }>): string {
  const hash = createHash('sha256')
  const sorted = entries
    .map(e => ({ path: normalizeSkillPath(e.path), data: e.data }))
    .filter(e => e.path !== '.skill-source.json')
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const entry of sorted) {
    const data = /(^|\/)skill\.md$/i.test(entry.path)
      ? Buffer.from(canonicalSkillMd(entry.data.toString('utf8')), 'utf8')
      : entry.data
    hash.update(entry.path)
    hash.update('\0')
    hash.update(String(data.length))
    hash.update('\0')
    hash.update(data)
    hash.update('\0')
  }
  return hash.digest('hex')
}

/** Content digest of an upstream bundle — what the update check compares. */
export function skillBundleDigest(files: Array<{ path: string; contents: string }>): string {
  return digestSkillEntries(files.map(f => ({ path: f.path, data: Buffer.from(f.contents, 'utf8') })))
}

async function readSkillDirEntries(dir: string, rel = ''): Promise<Array<{ path: string; data: Buffer }>> {
  const out: Array<{ path: string; data: Buffer }> = []
  const entries = await readdir(rel ? join(dir, rel) : dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.skill-source.json') continue
    const childRel = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...await readSkillDirEntries(dir, childRel))
    else if (entry.isFile()) out.push({ path: childRel, data: await readFile(join(dir, childRel)) })
  }
  return out
}

/** Content digest of an installed skill directory; undefined when unreadable. */
export async function skillDirDigest(dir: string): Promise<string | undefined> {
  try {
    return digestSkillEntries(await readSkillDirEntries(dir))
  } catch {
    return undefined
  }
}

export interface SkillUpdateCheck {
  updateAvailable: boolean
  error?: string
}

/** Synthesize an upstream origin for legacy managed sidecars that recorded
 *  only `source` (`owner/repo`). Anything that is not exactly two clean path
 *  segments (URLs, local paths, tarballs, nested ids) yields undefined. */
export function deriveSkillOrigin(source: string | undefined, name: string): AgentSkillOrigin | undefined {
  if (!source || !isSafeSkillName(name)) return undefined
  const parts = source.split('/')
  if (parts.length !== 2) return undefined
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return undefined
    if (/[\\:\x00-\x20]/.test(part)) return undefined
    if (part !== part.trim() || part.endsWith('.')) return undefined
  }
  return { id: `${source}/${name}` }
}

/** Compare a managed skill's local files against its upstream bundle. Skills
 *  without a recorded origin report no update and make no network call; a
 *  legacy row carrying only `source` falls back to the derived origin. */
export async function checkSkillUpdate(
  row: Pick<AgentSkillRow, 'name' | 'path' | 'upstream'> & { source?: string },
): Promise<SkillUpdateCheck> {
  const origin = row.upstream?.id ? row.upstream : deriveSkillOrigin(row.source, row.name)
  if (!origin?.id || !row.path) return { updateAvailable: false }
  try {
    const bundle = await fetchSkillBundle(origin.id, origin.registryId)
    const local = await skillDirDigest(row.path)
    if (local === undefined) return { updateAvailable: false }
    return { updateAvailable: skillBundleDigest(bundle.files) !== local }
  } catch (e) {
    return { updateAvailable: false, error: errorMessage(e) }
  }
}

/** Re-fetch a skill's upstream bundle and replace its installed files through
 *  the store seam, preserving install metadata and enabled state. */
export async function updateSkill(
  name: string,
  origin: AgentSkillOrigin,
  store: AgentSkillStoreService,
): Promise<InstallResult> {
  if (!isSafeSkillName(name)) return { ok: false, error: `invalid skill name "${name}"` }
  if (!store.update) return { ok: false, error: 'skill store does not support updates' }
  let bundle: FetchedSkillBundle
  try {
    bundle = await fetchSkillBundle(origin.id, origin.registryId)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  const originMeta = { id: origin.id, ...(origin.registryId ? { registryId: origin.registryId } : {}) }
  try {
    await store.update(name, bundle.files, bundle.source, originMeta)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
  return { ok: true, name }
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
export async function installSource(source: string, store: AgentSkillStoreService): Promise<InstallResult[]> {
  const { search: unifiedSearch } = await import('@lucky/registry')
  const { results } = await unifiedSearch('skill', source)
  const hits = results.filter(s => s.id.startsWith(`${source}/`))
  const seen = new Set(hits.map(s => s.id))
  return Promise.all(
    [...seen].map((id) => {
      const hit = hits.find(h => h.id === id)
      return install(id, hit?.registryId, store)
    }),
  )
}

/** One-shot bootstrap: on a brand-new install (no skills on disk yet),
 *  fetch the full default source. Once the user has any skill present
 *  the directory is considered theirs to manage — use `skill install`
 *  / `installSource` to add more. Re-running on every startup would
 *  be wasted hub traffic and noisy logs. */
export async function initDefaultSkills(store: AgentSkillStoreService): Promise<void> {
  await ensureDir(SKILLS_DIR)
  if ((await readdir(SKILLS_DIR)).length > 0) return
  log.info({ source: DEFAULT_SOURCE }, 'first boot, installing default skills')
  const results = await installSource(DEFAULT_SOURCE, store)
  const ok = results.filter(r => r.ok).length
  log.info({ installed: ok, failed: results.length - ok }, 'default skills done')
}
