/**
 * Lucky-skill plugin — mounts dsh's own filesystem skill provider over the two
 * roots lucky owns, and publishes the engine-neutral skill store
 * (`ctx.skillStore`) lucky's console reads and writes through.
 *
 * The roots: `~/.lucky/skills` (the user's installed skills) and the
 * `.agents/skills` root lucky's own tree carries. Discovery, `SKILL.md`
 * frontmatter parsing, invocation policy and the catalog watch are all dsh's
 * (`skill-filesystem`); lucky contributes the roots, so the catalog dsh
 * discovers is exactly the one lucky's hub installs into.
 *
 * The store's catalog is dsh's own registry (`ctx.skills`) — no lucky-side
 * scan or parse. Install, uninstall and enable/disable land in the registered
 * user root (`~/.lucky/skills`): the provider watches that root, so the
 * catalog follows without a push. The tree's own root is read-only.
 *
 * `includeDefaultRoots` is off — the preset's own `skill-filesystem` row
 * already covers the project and user roots; this row adds lucky's roots to
 * the global layer, where the registry merges it under the preset's.
 */

import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentSkillDefinition, AgentSkillOrigin, AgentSkillRow, AgentSkillStoreService } from '@lucky/agent-contract'
import { PROJECT_SKILLS_DIR, USER_SKILLS_DIR, deriveSkillOrigin } from '@lucky/skill'
import { parseSkillFrontmatter } from '@lucky/skill/frontmatter.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-skill'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['skills'] as const

/** Plugin configuration schema (no options — the skill roots are lucky's own). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

const log = logger('skill')
const USER_SKILLS_ROOT = resolve(USER_SKILLS_DIR)

// ── Engine-native registry ──────────────────────────────────────
// Structural face of the ctx.skills registry (its real interface is
// peer-only, kept in sync with @deepseek-ai/dsh-skill by this plugin).

interface SkillInvocationFace {
  modelInvocable: boolean
  userInvocable: boolean
}

interface SkillSummaryFace {
  name: string
  description: string
  source: string
  provider: string
  path?: string
  invocation?: SkillInvocationFace
  resourceBase?: { kind: string; path?: string }
}

interface SkillDefinitionFace extends SkillSummaryFace {
  content: string
  metadata?: Record<string, unknown>
}

interface RegistrySkillFace {
  list(options?: { cwd?: string; scope?: unknown }): Promise<SkillSummaryFace[]>
  get(name: string, options?: { cwd?: string; scope?: unknown }): Promise<SkillDefinitionFace | undefined>
}

interface RegistryView {
  reg: RegistrySkillFace
  scope?: unknown
  lease?: AsyncDisposable
}

/** Registry read options carrying the preset standing scope. */
function viewOptions(scope: unknown, cwd?: string): { cwd: string; scope?: unknown } {
  return { cwd: cwd ?? process.cwd(), ...(scope !== undefined ? { scope } : {}) }
}

/** A skill directory name must be one path segment. */
function isSafeSkillName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (/[\\/:\x00-\x1f]/.test(name)) return false
  return name === name.trim() && !name.endsWith('.')
}

/** Whether `target` lies inside `root` (the root itself included). */
function inside(root: string, target: string): boolean {
  return insideResolved(resolve(root), target)
}

function insideResolved(root: string, target: string): boolean {
  const t = resolve(target)
  return t === root || t.startsWith(root + sep)
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

/** The skill's directory, from a registry summary/definition. */
function dirOf(skill: Pick<SkillSummaryFace, 'path' | 'resourceBase'>): string {
  if (skill.resourceBase?.kind === 'directory' && skill.resourceBase.path) return skill.resourceBase.path
  return skill.path ? dirname(skill.path) : ''
}

/** When a skill directory came to exist — 0 when there is nothing to stat. */
async function directoryMtime(path: string): Promise<number> {
  if (!path) return 0
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return 0
  }
}

interface DirMeta {
  source?: string
  installedAt: number
  managed: boolean
  upstream?: AgentSkillOrigin
}
const ZERO_META: DirMeta = { installedAt: 0, managed: false }

/** One console row from a registry summary plus its cached directory metadata. */
function rowFromSummary(s: SkillSummaryFace, dir: string, meta: DirMeta): AgentSkillRow {
  const enabled = s.invocation?.modelInvocable !== false && s.invocation?.userInvocable !== false
  const upstream = meta.managed
    ? (meta.upstream ?? deriveSkillOrigin(meta.source, s.name))
    : undefined
  return {
    name: s.name,
    description: s.description,
    source: meta.managed ? (meta.source ?? s.source) : s.source,
    provider: s.provider,
    origin: meta.managed ? 'user' : s.source,
    ...(dir ? { path: dir } : {}),
    enabled,
    managed: meta.managed,
    installedAt: meta.installedAt,
    ...(upstream ? { upstream } : {}),
    ...(s.invocation ? { invocation: s.invocation } : {}),
    body: '',
  }
}

/** Hub provenance the skill directory carries (`.skill-source.json`): where
 *  the bundle came from, when it landed and the upstream id an update
 *  re-fetches. Absent for hand-written skills. */
type SourceMeta = { source?: string; installedAt?: number; id?: string; registryId?: string; updatedAt?: number }
const sourceMetaMemo = new Map<string, { mtimeMs: number; meta: SourceMeta }>()
async function readSourceMeta(dir: string): Promise<SourceMeta> {
  const file = join(dir, '.skill-source.json')
  try {
    const mtimeMs = (await stat(file)).mtimeMs
    const hit = sourceMetaMemo.get(file)
    if (hit !== undefined && hit.mtimeMs === mtimeMs) return hit.meta
    const meta = JSON.parse(await readFile(file, 'utf-8')) as SourceMeta
    sourceMetaMemo.set(file, { mtimeMs, meta })
    return meta
  } catch {
    return {}
  }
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

/** The provenance sidecar — where a managed skill came from and when. */
function sourceSidecar(
  source: string,
  installedAt: number,
  origin: AgentSkillOrigin | undefined,
  updatedAt?: number,
): string {
  return JSON.stringify({
    source,
    installedAt,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(origin?.id ? { id: origin.id } : {}),
    ...(origin?.registryId ? { registryId: origin.registryId } : {}),
  }, null, 2)
}

/** Write one already-quarantined bundle into the user root: stage every file
 *  under a dot-directory, drop the provenance sidecar, then rename into place.
 *  The agent layer owns the skill store; the hub only fetches and gates. */
async function writeSkillBundle(
  name: string,
  files: Array<{ path: string; contents: string }>,
  source: string,
  origin?: AgentSkillOrigin,
): Promise<void> {
  if (!isSafeSkillName(name)) throw new Error(`Invalid skill name "${name}".`)
  await mkdir(USER_SKILLS_DIR, { recursive: true })
  const dst = join(USER_SKILLS_DIR, name)
  if (await pathExists(dst)) throw new Error(`Skill "${name}" is already installed. Uninstall first to overwrite.`)
  const stage = join(USER_SKILLS_DIR, `.${name}.stage-${process.pid}-${Date.now()}`)
  try {
    await mkdir(stage, { recursive: true })
    for (const f of files) {
      const target = join(stage, f.path)
      if (!inside(stage, target)) throw new Error(`skill bundle path escapes the install dir: ${f.path}`)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, f.contents)
    }
    await writeFile(join(stage, '.skill-source.json'), sourceSidecar(source, Date.now(), origin))
    await rename(stage, dst)
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined)
  }
}

class DshSkillStore extends Service implements AgentSkillStoreService {
  /** Per-directory provenance + install time; cleared whenever the catalog
   *  invalidates (`skills/change`) or this store writes a skill directory.
   *  Scope changes do not move a directory's filesystem metadata. */
  private readonly dirMeta = new Map<string, DirMeta>()
  private metaGeneration = 0

  constructor(ctx: Context) {
    super(ctx, 'skillStore')
    const events = ctx as unknown as { on(event: string, callback: () => void): () => void }
    const off = events.on('skills/change', () => { this.resetMeta() })
    ctx.effect(() => off, 'lucky-skill.meta-cache')
  }

  private resetMeta(): void {
    this.metaGeneration += 1
    this.dirMeta.clear()
  }

  /** Resolve directory metadata for one batch of summaries: cache hits are
   *  read synchronously, misses load concurrently and once per unique dir. */
  private async rowsFromSummaries(listed: readonly SkillSummaryFace[]): Promise<AgentSkillRow[]> {
    const dirs = listed.map(dirOf)
    const dirMeta = this.dirMeta
    const generation = this.metaGeneration
    const resolved = new Map<string, DirMeta>()
    const pending = new Map<string, Promise<DirMeta>>()
    for (const dir of dirs) {
      if (dir === '' || resolved.has(dir) || pending.has(dir)) continue
      const hit = dirMeta.get(dir)
      if (hit !== undefined) {
        resolved.set(dir, hit)
        continue
      }
      const managed = insideResolved(USER_SKILLS_ROOT, dir)
      pending.set(dir, (async () => {
        const meta = managed ? await readSourceMeta(dir) : {}
        return {
          installedAt: meta.installedAt ?? await directoryMtime(dir),
          managed,
          ...(meta.source !== undefined ? { source: meta.source } : {}),
          ...(meta.id !== undefined
            ? { upstream: { id: meta.id, ...(meta.registryId !== undefined ? { registryId: meta.registryId } : {}) } }
            : {}),
        }
      })())
    }
    if (pending.size > 0) {
      const loaded = await Promise.all([...pending].map(async ([dir, task]) => [dir, await task] as const))
      for (const [dir, value] of loaded) {
        resolved.set(dir, value)
        if (generation === this.metaGeneration) dirMeta.set(dir, value)
      }
    }
    return listed.map((s, i) => rowFromSummary(s, dirs[i] ?? '', resolved.get(dirs[i] ?? '') ?? ZERO_META))
  }

  /** The registry view a dsh agent actually sees: the host registry plus the
   *  default preset's standing scope — the web bundle keeps native discovery
   *  (skill-filesystem rows) behind preset layers, so a scope-less list() reads
   *  the global layer alone and misses ~/.agents/skills & co. The scope rides
   *  the preset registry's revision lease, disposed by the caller once the read
   *  completes; undefined when the registry cannot be reached. */
  private async registry(): Promise<RegistryView | undefined> {
    try {
      const reg = this.ctx.get('skills') as RegistrySkillFace | undefined
      if (!reg) return undefined
      const presets = this.ctx.get('agentPresets') as
        | { acquireScope(id?: string): Promise<{ key: unknown } & AsyncDisposable> }
        | undefined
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

  async list(options?: { cwd?: string }): Promise<AgentSkillRow[]> {
    const view = await this.registry()
    if (!view) return []
    try {
      const listed = await view.reg.list(viewOptions(view.scope, options?.cwd))
      return await this.rowsFromSummaries(listed)
    } catch (e) {
      log.warn({ err: errorMessage(e) }, 'registry skill list failed')
      return []
    } finally {
      await view.lease?.[Symbol.asyncDispose]?.()
    }
  }

  async get(name: string, options?: { cwd?: string }): Promise<AgentSkillDefinition | undefined> {
    const view = await this.registry()
    if (!view) return undefined
    try {
      const def = await view.reg.get(name, viewOptions(view.scope, options?.cwd))
      if (!def) return undefined
      const [row] = await this.rowsFromSummaries([def])
      return { ...row, body: def.content, content: def.content }
    } catch (e) {
      log.warn({ skill: name, err: errorMessage(e) }, 'registry skill load failed')
      return undefined
    } finally {
      await view.lease?.[Symbol.asyncDispose]?.()
    }
  }

  /** Write one already-quarantined bundle into the user root. */
  async install(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: AgentSkillOrigin,
  ): Promise<void> {
    await writeSkillBundle(name, files, source ?? 'local', origin)
    this.resetMeta()
    // Invalidate the catalog before the RPC returns so the caller's next list
    // sees the new skill without waiting for the filesystem watcher.
    this.emitObserved(join(USER_SKILLS_DIR, name, 'SKILL.md'))
  }

  /** Replace an installed skill's files with a new upstream bundle: stage the
   *  replacement, swap it into place, then keep the recorded install time,
   *  provenance and enabled state across the swap. */
  async update(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
    origin?: AgentSkillOrigin,
  ): Promise<void> {
    if (!isSafeSkillName(name)) throw new Error(`Invalid skill name "${name}".`)
    const dst = join(USER_SKILLS_DIR, name)
    if (!(await pathExists(dst))) throw new Error(`Skill "${name}" is not installed.`)
    const meta = await readSourceMeta(dst)
    const oldSkillMd = await readFile(join(dst, 'SKILL.md'), 'utf-8').catch(() => undefined)
    const oldData = oldSkillMd === undefined ? null : parseSkillFrontmatter(oldSkillMd).data
    const wasEnabled = oldData === null
      || (oldData['disable-model-invocation'] !== true && oldData['user-invocable'] !== false)
    const nextOrigin = origin ?? (meta.id !== undefined
      ? { id: meta.id, ...(meta.registryId !== undefined ? { registryId: meta.registryId } : {}) }
      : undefined)
    await mkdir(USER_SKILLS_DIR, { recursive: true })
    const stage = join(USER_SKILLS_DIR, `.${name}.stage-${process.pid}-${Date.now()}`)
    const backup = join(USER_SKILLS_DIR, `.${name}.old-${process.pid}-${Date.now()}`)
    try {
      await mkdir(stage, { recursive: true })
      for (const f of files) {
        const target = join(stage, f.path)
        if (!inside(stage, target)) throw new Error(`skill bundle path escapes the install dir: ${f.path}`)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, f.contents)
      }
      await writeFile(
        join(stage, '.skill-source.json'),
        sourceSidecar(source ?? meta.source ?? 'local', meta.installedAt ?? await directoryMtime(dst), nextOrigin, Date.now()),
      )
      await rename(dst, backup)
      try {
        await rename(stage, dst)
      } catch (e) {
        await rename(backup, dst).catch(() => undefined)
        throw e
      }
      await rm(backup, { recursive: true, force: true }).catch(() => undefined)
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => undefined)
    }
    this.resetMeta()
    const skillFile = join(dst, 'SKILL.md')
    if (await pathExists(skillFile)) await this.setEnabled(name, wasEnabled)
    else this.emitObserved(skillFile)
  }

  /** dsh's skill provider invalidates its catalog on the fs/observed seam. */
  private emitObserved(file: string): void {
    const events = this.ctx as unknown as { emit(event: string, ...args: unknown[]): void }
    events.emit('fs/observed', { targetKey: file, displayPath: file }, { kind: 'present', version: '' }, { name: 'write' })
  }

  async remove(name: string): Promise<void> {
    if (!isSafeSkillName(name)) throw new Error(`Invalid skill name "${name}".`)
    const dir = join(USER_SKILLS_DIR, name)
    if (!(await pathExists(dir))) throw new Error(`Skill "${name}" not installed.`)
    await rm(dir, { recursive: true, force: true })
    this.resetMeta()
    this.emitObserved(join(dir, 'SKILL.md'))
  }

  /** Switch one installed skill off or on by rewriting its own frontmatter —
   *  dsh's `disable-model-invocation` is the provider's switch, so the state
   *  reads the same on every surface. */
  async setEnabled(name: string, enabled: boolean): Promise<void> {
    if (!isSafeSkillName(name)) throw new Error(`Invalid skill name "${name}".`)
    const dir = join(USER_SKILLS_DIR, name)
    const file = join(dir, 'SKILL.md')
    if (!(await pathExists(file))) throw new Error(`Skill "${name}" not installed.`)
    const { data, body } = parseSkillFrontmatter(await readFile(file, 'utf-8'))
    // A file with no frontmatter gets one carrying the fields dsh requires, or
    // the rewrite would turn a usable skill into one the provider skips. The
    // registry lookup (and its full rescan) only runs for that rare shape.
    const next: Record<string, unknown> = data ?? { name, description: (await this.get(name))?.description ?? '' }
    next.name ??= name
    if (enabled) delete next['disable-model-invocation']
    else next['disable-model-invocation'] = true
    await writeAtomicText(file, `---\n${stringifyYaml(next)}---\n\n${body}\n`)
    this.resetMeta()
    // dsh's skill provider invalidates its catalog on the fs/observed seam;
    // without this the registry serves the pre-write catalog until its own
    // watcher settles and the next list reads the old switch back.
    this.emitObserved(file)
  }

  /** The registry's own invalidation event. */
  watch(listener: () => void): () => void {
    const events = this.ctx as unknown as { on(event: string, callback: () => void): () => void }
    return events.on('skills/change', listener)
  }
}

export async function apply(ctx: Context, _config: ResolvedConfig): Promise<void> {
  const mod = await import('@deepseek-ai/dsh-skill-filesystem')
  // Every field is filled explicitly: a direct `ctx.plugin` bypasses the
  // Schemastery defaults the config loader would otherwise apply.
  ctx.plugin(
    { name: mod.name, apply: mod.apply, inject: mod.inject, Config: mod.Config },
    {
      providerName: 'lucky',
      includeDefaultRoots: false,
      customSkillDirs: [USER_SKILLS_DIR, ...(PROJECT_SKILLS_DIR ? [PROJECT_SKILLS_DIR] : [])],
      watch: true,
      watchUsePolling: false,
      watchStabilityThresholdMs: 200,
      watchPollIntervalMs: 100,
      watchMaxProjects: 128,
      watchFollowSymlinks: true,
    },
  )
  new DshSkillStore(ctx)
}
