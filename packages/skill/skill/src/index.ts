import { errorMessage } from '@lucky/util-core/errors.js'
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
 * A SKILL.md is parsed by dsh's own rules (see `frontmatter.ts`) and the
 * catalog the model reads is dsh's `ctx.skills` — the filesystem provider the
 * lucky-skill plugin mounts over this root. This service owns the hub
 * round-trip and the on-disk store, not the agent-facing catalog.
 */
import { mkdir, readFile, writeFile, readdir, stat, rm, access } from 'node:fs/promises'
import { join, dirname, resolve, sep } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import {
  frontmatterErrors,
  invocationDisabled,
  parseSkillFrontmatter,
  parseSkillLenient,
  firstMarkdownLine,
} from './frontmatter.js'
import { getLuckyDir } from '@lucky/home-paths'
import { appAsset } from '@lucky/util-core/app-paths.js'
import { hasInjectionPattern as scanForInjection } from '@lucky/util-core/scan.js'
import { sourceBaseUrl } from '@lucky/registry'
import { isAgentRuntimeReady, getAgentContext } from '@lucky/agent-runtime'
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

// ── dsh registry seam ────────────────────────────────────────────
// Structural face of the ctx.skills registry (its real interface is
// peer-only, kept in sync with @deepseek-ai/dsh-skill by the lucky-skill
// plugin). Model-facing reads go through the shared registry when the
// embedded dsh host is up — one catalog across both loops — while the
// local store stays the management/CLI/no-host read path.
interface RegistrySkillFace {
  list(options?: { cwd?: string; scope?: unknown }): Promise<
    Array<{
      name: string
      description: string
      source: string
      provider: string
      invocation?: { modelInvocable: boolean; userInvocable: boolean }
      resourceBase?: { kind: string; path?: string }
    }>
  >
  get(
    name: string,
    options?: { cwd?: string; scope?: unknown }
  ): Promise<
    | {
      name: string
      content: string
      path?: string
      invocation?: { modelInvocable: boolean }
      resourceBase?: { kind: string; path?: string }
    }
    | undefined
  >
}

/** The registry view a dsh agent actually sees: the host registry plus the
 *  default preset's standing scope — the web bundle keeps native discovery
 *  (skill-filesystem rows) behind preset layers, so a scope-less list() reads
 *  the global layer alone and misses ~/.agents/skills & co. The scope rides
 *  the preset registry's revision lease, disposed by the caller once the read
 *  completes; undefined when the host is down. */
async function dshRegistry(): Promise<
  { reg: RegistrySkillFace; scope?: unknown; lease?: AsyncDisposable } | undefined
> {
  if (!isAgentRuntimeReady()) return undefined
  try {
    const ctx = await getAgentContext()
    const reg = (ctx as unknown as { skills?: RegistrySkillFace }).skills
    if (!reg) return undefined
    const presets = (ctx as unknown as { get?: (n: string) => unknown }).get?.('agentPresets') as
      { acquireScope(id?: string): Promise<{ key: unknown } & AsyncDisposable> } | undefined
    let lease: ({ key: unknown } & AsyncDisposable) | undefined
    try {
      lease = await presets?.acquireScope()
    } catch {
      // An unusable default preset falls back to the global registry, the
      // same way dsh's own skill catalog treats an unknown recorded preset.
      lease = undefined
    }
    return lease === undefined ? { reg } : { reg, scope: lease.key, lease }
  } catch {
    return undefined
  }
}

/** Registry read options carrying the preset standing scope. */
function viewOptions(view: { scope?: unknown }): { cwd: string; scope?: unknown } {
  return { cwd: process.cwd(), ...(view.scope !== undefined ? { scope: view.scope } : {}) }
}

/** Poke the mounted lucky-skill plugin to re-sync its per-skill registry
 *  entries after a programmatic store mutation (install/uninstall/toggle).
 *  No-op when the host is down — the plugin's filesystem watcher is the
 *  fallback there. */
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
  await writeFile(file, `---\n${stringifyYaml(next)}---\n\n${body}\n`)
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

export interface SkillInfo {
  name: string
  description: string
  installed: boolean
  available: boolean
  source?: string
  installedPath?: string
  integrity?: SkillIntegrity
}

export interface SkillIntegrity {
  ok: boolean
  name: string
  issues: string[]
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

const LOCAL_SKILLS_FILE = join(getLuckyDir(), 'cache', 'skills-local.json')
let localSkillsDiskLoaded = false
interface LocalSkillsSnapshot { mtimeMs: number; rows: InstalledSkill[] }

async function readLocalSkillsDisk(): Promise<LocalSkillsSnapshot | null> {
  try {
    return JSON.parse(await readFile(LOCAL_SKILLS_FILE, 'utf-8')) as LocalSkillsSnapshot
  } catch {
    return null
  }
}

async function writeLocalSkillsDisk(snapshot: LocalSkillsSnapshot): Promise<void> {
  try {
    await mkdir(dirname(LOCAL_SKILLS_FILE), { recursive: true })
    await writeFile(LOCAL_SKILLS_FILE, JSON.stringify(snapshot), 'utf-8')
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'local skill cache write failed')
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
  const mtimeMs = await stat(SKILLS_DIR).then(s => s.mtimeMs).catch(() => 0)
  if (!localSkillsDiskLoaded) {
    localSkillsDiskLoaded = true
    const disk = await readLocalSkillsDisk()
    if (disk !== null && mtimeMs > 0 && disk.mtimeMs === mtimeMs) return disk.rows
  }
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
  if (mtimeMs > 0) void writeLocalSkillsDisk({ mtimeMs, rows })
  return rows
}

export async function search(keyword: string): Promise<InstalledSkill[]> {
  const k = keyword.toLowerCase()
  return (await list()).filter(s => s.name.toLowerCase().includes(k) || s.description.toLowerCase().includes(k))
}

/** One API row for a dsh-native registry skill (managed outside lucky's
 *  dir — read-only for the lucky surfaces). Shape-compatible with
 *  {@link InstalledSkill}; `provider`/`managed` mark the origin. */
export interface RegistrySkillRow {
  name: string
  description: string
  source: string
  /** Registry provider that owns the body — 'lucky' rows are lucky-managed
   *  and never returned here. */
  provider: string
  origin: string
  path: string
  installedAt: number
  properties: { name: string; description: string }
  body: string
  enabled: boolean
  /** dsh's own invocation policy, passed through verbatim — absent on
   *  lucky-owned rows, which carry no frontmatter policy. */
  invocation?: { modelInvocable: boolean; userInvocable: boolean }
  managed: false
}

/** When a skill directory came to exist — the only install time a dsh-native
 *  row has, since lucky never wrote it (the local scan falls back the same
 *  way). 0 when there is nothing to stat, which the surfaces render as no
 *  date rather than as the epoch. */
async function directoryMtime(path: string): Promise<number> {
  if (!path) return 0
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return 0
  }
}

let nativeSkillsCache: { at: number; rows: RegistrySkillRow[] } | null = null
let nativeSkillsInflight: Promise<RegistrySkillRow[] | null> | null = null
let nativeSkillsDiskLoaded = false
const NATIVE_SKILLS_TTL_MS = 5 * 60_000
const NATIVE_SKILLS_FILE = join(getLuckyDir(), 'cache', 'skills-native.json')

async function readNativeSkillsDisk(): Promise<RegistrySkillRow[] | null> {
  try {
    return JSON.parse(await readFile(NATIVE_SKILLS_FILE, 'utf-8')) as RegistrySkillRow[]
  } catch {
    return null
  }
}

async function writeNativeSkillsDisk(rows: RegistrySkillRow[]): Promise<void> {
  try {
    await mkdir(dirname(NATIVE_SKILLS_FILE), { recursive: true })
    await writeFile(NATIVE_SKILLS_FILE, JSON.stringify(rows), 'utf-8')
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'native skill cache write failed')
  }
}

/** The dsh-native share of the shared catalog, cached briefly: the registry
 *  list walks every contribution's directory for its mtime, and the Skills
 *  panel re-reads on every unrelated skill event. A disk snapshot makes the
 *  first open after a restart answer immediately while the live walk refreshes
 *  in the background. */
export async function registrySkills(): Promise<RegistrySkillRow[]> {
  if (nativeSkillsCache !== null && Date.now() - nativeSkillsCache.at < NATIVE_SKILLS_TTL_MS) {
    return nativeSkillsCache.rows
  }
  // Stale-while-revalidate: a cached row set (memory or the disk snapshot)
  // answers immediately; the registry walk refreshes behind it.
  if (nativeSkillsCache !== null) {
    void refreshNativeSkills()
    return nativeSkillsCache.rows
  }
  if (!nativeSkillsDiskLoaded) {
    nativeSkillsDiskLoaded = true
    const disk = await readNativeSkillsDisk()
    if (disk !== null && nativeSkillsCache === null) {
      nativeSkillsCache = { at: 0, rows: disk }
      void refreshNativeSkills()
      return disk
    }
  }
  return refreshNativeSkills()
}

async function refreshNativeSkills(): Promise<RegistrySkillRow[]> {
  if (nativeSkillsInflight !== null) {
    return (await nativeSkillsInflight) ?? nativeSkillsCache?.rows ?? []
  }
  nativeSkillsInflight = loadRegistrySkills()
  try {
    const rows = await nativeSkillsInflight
    if (rows === null) return nativeSkillsCache?.rows ?? []
    nativeSkillsCache = { at: Date.now(), rows }
    if (rows.length > 0 || nativeSkillsDiskLoaded) void writeNativeSkillsDisk(rows)
    return rows
  } finally {
    nativeSkillsInflight = null
  }
}

/** The dsh-native share of the shared catalog (host up only): every registry
 *  entry whose body is NOT owned by the lucky-skill bridge — ~/.agents/skills,
 *  project dirs, bundled/runtime contributions. Lucky-owned entries are
 *  served from the local scan; the local store wins name collisions. */
async function loadRegistrySkills(): Promise<RegistrySkillRow[] | null> {
  const view = await dshRegistry()
  if (!view) return null
  try {
    const luckyNames = new Set((await list()).map(s => s.name))
    const listed = await view.reg.list(viewOptions(view))
    return await Promise.all(
      listed
        .filter(s => s.provider !== 'lucky' && !luckyNames.has(s.name))
        .map(async (s) => {
          const dir = s.resourceBase?.kind === 'directory' ? (s.resourceBase.path ?? '') : ''
          return {
            name: s.name,
            description: s.description,
            source: s.source,
            provider: s.provider,
            origin: s.source,
            path: dir,
            installedAt: await directoryMtime(dir),
            properties: { name: s.name, description: s.description },
            body: '',
            enabled: s.invocation?.modelInvocable !== false && s.invocation?.userInvocable !== false,
            invocation: s.invocation,
            managed: false as const,
          }
        }),
    )
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'registry skill list failed — lucky store only')
    return null
  } finally {
    await view.lease?.[Symbol.asyncDispose]?.()
  }
}

/** Load one dsh-native registry skill's full body (undefined when the name
 *  belongs to the lucky store or the host is down). */
export async function registryGet(name: string): Promise<RegistrySkillRow | undefined> {
  if (await exists(name)) return undefined
  const view = await dshRegistry()
  if (!view) return undefined
  try {
    const s = await view.reg.get(name, viewOptions(view))
    if (s === undefined) return undefined
    const listed = (await view.reg.list(viewOptions(view))).find(e => e.name === name)
    const description = listed?.description ?? firstMarkdownLine(s.content)
    return {
      name: s.name,
      description,
      source: listed?.source ?? '',
      provider: listed?.provider ?? 'dsh',
      origin: listed?.source ?? '',
      path: s.resourceBase?.kind === 'directory' ? (s.resourceBase.path ?? '') : (s.path ?? ''),
      installedAt: await directoryMtime(
        s.resourceBase?.kind === 'directory' ? (s.resourceBase.path ?? '') : (s.path ?? ''),
      ),
      properties: { name: s.name, description },
      body: s.content,
      enabled: listed?.invocation?.modelInvocable !== false && listed?.invocation?.userInvocable !== false,
      invocation: listed?.invocation,
      managed: false as const,
    }
  } catch (e) {
    log.warn({ skill: name, err: errorMessage(e) }, 'registry skill load failed')
    return undefined
  }
}

export async function get(name: string): Promise<InstalledSkill | null> {
  return (await list()).find(s => s.name === name) ?? null
}

export async function exists(name: string): Promise<boolean> {
  return pathExists(join(SKILLS_DIR, name, 'SKILL.md'))
}

/** Check whether the local install is intact — directory present,
 *  SKILL.md present, frontmatter parses + validates, source metadata
 *  recorded. Used at startup so a corrupted skill is reinstalled instead
 *  of being silently fed to the agent. */
export async function verify(name: string): Promise<SkillIntegrity> {
  const issues: string[] = []
  const skillDir = join(SKILLS_DIR, name)
  if (!(await pathExists(skillDir))) return { ok: false, name, issues: ['directory missing'] }
  const skillMd = join(skillDir, 'SKILL.md')
  if (!(await pathExists(skillMd))) return { ok: false, name, issues: ['SKILL.md missing'] }
  try {
    const errs = frontmatterErrors(await readFile(skillMd, 'utf-8'))
    if (errs.length > 0) issues.push(`invalid frontmatter: ${errs.join('; ')}`)
  } catch (e) {
    issues.push(`unreadable: ${errorMessage(e)}`)
  }
  if (!(await pathExists(metadataFile(skillDir)))) issues.push('source metadata missing')
  return { ok: issues.length === 0, name, issues }
}

/** Verify every installed skill. Returns the per-skill integrity report. */
export async function verifyAll(): Promise<SkillIntegrity[]> {
  await ensureDir(SKILLS_DIR)
  const entries = await readdir(SKILLS_DIR, { withFileTypes: true })
  return Promise.all(entries.filter(e => e.isDirectory()).map(e => verify(e.name)))
}

/** True when a downloaded file path would escape the install dir (path
 *  traversal — a hostile bundle writing `../../evil` outside the skill). */
function escapesInstallDir(dst: string, relPath: string): boolean {
  const target = resolve(dst, relPath)
  return target !== resolve(dst) && !target.startsWith(resolve(dst) + sep)
}

/** Install a skill by hub id (`anthropics/skills/pdf`, etc.). Returns
 *  the parsed SKILL.md so callers can confirm metadata post-install.
 *  `registryId` selects the source adapter (defaults to skills.sh);
 *  the adapter's `fetch` resolves the id into files. */
export async function install(hubId: string, registryId?: string): Promise<InstallResult> {
  // Derive the skill directory name from the id
  const name = hubId.split('/').pop()
  if (!name) return { ok: false, error: `invalid hub id "${hubId}"` }

  await ensureDir(SKILLS_DIR)
  const dst = join(SKILLS_DIR, name)
  if (await pathExists(dst)) {
    return { ok: false, error: `Skill "${name}" is already installed. Uninstall first to overwrite.` }
  }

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
  let files: Array<{ path: string; contents: string }>
  let source: string
  try {
    const bundle = await adapter.fetch(hubId, src)
    files = bundle.files
    source = bundle.source
  } catch (e) {
    return { ok: false, error: `download failed: ${errorMessage(e)}` }
  }
  if (files.length === 0) return { ok: false, error: `hub returned no files for "${hubId}"` }

  // Security gate (Hermes quarantine parity): reject a bundle that tries to
  // write outside the install dir or smuggle prompt-injection into SKILL.md.
  const quarantined: string[] = []
  for (const f of files) {
    if (escapesInstallDir(dst, f.path)) quarantined.push(`${f.path} (path traversal)`)
    else if (f.path.toLowerCase().endsWith('skill.md') && scanForInjection(f.contents)) {
      quarantined.push(`${f.path} (prompt-injection pattern)`)
    }
  }
  if (quarantined.length) {
    log.warn({ skill: name, files: quarantined }, 'install quarantined — refusing to write')
    return { ok: false, error: `skill bundle failed quarantine: ${quarantined.join('; ')}` }
  }

  await ensureDir(dst)
  for (const f of files) {
    const target = join(dst, f.path)
    await ensureDir(dirname(target))
    await writeFile(target, f.contents)
  }
  await writeFile(metadataFile(dst), JSON.stringify({ source, installedAt: Date.now() }, null, 2))
  const skill = await get(name)
  return skill ? { ok: true, skill } : { ok: false, error: 'install completed but SKILL.md not found post-write' }
}

export async function uninstall(name: string): Promise<{ ok: boolean; error?: string }> {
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
  if (!(await exists(name))) return { ok: false, error: `Skill "${name}" is not installed.` }
  // Resolve via unified search across all sources
  const { search: unifiedSearch } = await import('@lucky/registry')
  const { results } = await unifiedSearch('skill', name)
  const hit = results.find(s => s.name === name) ?? results.at(0)
  if (!hit) return { ok: false, error: `Skill "${name}" not found in any source.` }
  await rm(join(SKILLS_DIR, name), { recursive: true, force: true })
  return install(hit.id, hit.registryId)
}

// ── Prompt loading ─────────────────────────────────────────────
export async function load(name: string, sessionId?: string): Promise<string | null> {
  // Disabled = treated as "not found" so the skill tool returns the
  // same error a deleted skill would — consistent with the user's
  // expectation that an off skill is invisible to the LLM.
  if ((await get(name))?.enabled === false) return null
  // Host-up: load from the shared ctx.skills registry — the same catalog
  // the dsh loop's tool-skill serves, including dsh-native skills. The
  // local store remains the fallback for CLI/no-host runs.
  const reg = await dshRegistry()
  if (reg) {
    try {
      const skill = await reg.reg.get(name, viewOptions(reg))
      if (skill !== undefined) {
        if (skill.invocation?.modelInvocable === false || typeof skill.content !== 'string') return null
        // CC `getPromptForCommand` parity: the base-directory prefix +
        // skill-scoped placeholders are applied on load so bash-capable
        // skills can reference their bundled scripts.
        const dir =
          skill.resourceBase?.kind === 'directory'
            ? skill.resourceBase.path
            : skill.path
              ? dirname(skill.path)
              : undefined
        const prefix = dir ? `Base directory for this skill: ${dir}\n\n` : ''
        return `${prefix}${preprocessSkillContent(skill.content, dir, sessionId)}`
      }
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'registry skill load failed — using the local store')
    }
  }
  const skill = await get(name)
  if (!skill) return null
  // CC `getPromptForCommand` parity: the base-directory prefix + skill-scoped
  // placeholders are applied on load so bash-capable skills can reference
  // their bundled scripts.
  const prefix = skill.path ? `Base directory for this skill: ${skill.path}\n\n` : ''
  return `${prefix}${preprocessSkillContent(skill.body || '', skill.path, sessionId)}`
}

// ── Info ───────────────────────────────────────────────────────
export async function info(name: string): Promise<SkillInfo> {
  const installed = await get(name)
  const out: SkillInfo = { name, description: installed?.description ?? '', installed: !!installed, available: false }
  if (installed) {
    out.installedPath = installed.path
    out.source = installed.source
    out.integrity = await verify(name)
  }
  try {
    const { search: unifiedSearch } = await import('@lucky/registry')
    const { results } = await unifiedSearch('skill', name)
    const hit = results.find(s => s.name === name)
    if (hit) {
      out.available = true
      out.source ??= hit.source
    }
  } catch {
    /* sources offline → installed info still useful */
  }
  return out
}

// ── Validation ─────────────────────────────────────────────────
export function validate(content: string): { valid: boolean; errors: string[] } {
  const errors = frontmatterErrors(content)
  return { valid: errors.length === 0, errors }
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
export async function installSource(source: string): Promise<InstallResult[]> {
  const { search: unifiedSearch } = await import('@lucky/registry')
  const { results } = await unifiedSearch('skill', source)
  const hits = results.filter(s => s.id.startsWith(`${source}/`))
  const seen = new Set(hits.map(s => s.id))
  return Promise.all(
    [...seen].map((id) => {
      const hit = hits.find(h => h.id === id)
      return install(id, hit?.registryId)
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
