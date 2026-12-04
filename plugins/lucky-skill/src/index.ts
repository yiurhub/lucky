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
 * Both roots ride one provider, the same way: dsh's project-agents root is
 * resolved against the session's workspace, which for lucky's own tree is
 * never the session's project — so the skills the tree carries have to be a
 * root of lucky's, not dsh's project discovery.
 *
 * The roots are resolved here rather than in the composition patch: a `!!js`
 * expression sees the loader context and the Node globals, not lucky's own
 * home helper, and deriving `~/.lucky` a second time in YAML is the kind of
 * duplicate this plugin exists to avoid.
 *
 * `includeDefaultRoots` is off — the preset's own `skill-filesystem` row
 * already covers the project and user roots; this row adds lucky's roots to
 * the global layer, where the registry merges it under the preset's.
 *
 * The service merges two catalogs: lucky's own filesystem rows (written by
 * `@lucky/skill`) and the registry's engine-native rows. Lucky's rows always
 * win a name collision, and a body written here reaches the model through the
 * provider's watcher.
 */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentSkillDefinition, AgentSkillRow, AgentSkillStoreService } from '@lucky/agent-contract'
import { getLuckyDir } from '@lucky/home-paths'
import {
  PROJECT_SKILLS_DIR,
  USER_SKILLS_DIR,
  exists,
  get as getLocalSkill,
  list as listLocalSkills,
  setDisabled,
  uninstall,
  writeSkillBundle,
} from '@lucky/skill'
import { firstMarkdownLine } from '@lucky/skill/frontmatter.js'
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

// ── Engine-native registry ──────────────────────────────────────
// Structural face of the ctx.skills registry (its real interface is
// peer-only, kept in sync with @deepseek-ai/dsh-skill by this plugin).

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

interface RegistryView {
  reg: RegistrySkillFace
  scope?: unknown
  lease?: AsyncDisposable
}

/** Registry read options carrying the preset standing scope. */
function viewOptions(scope: unknown, cwd?: string): { cwd: string; scope?: unknown } {
  return { cwd: cwd ?? process.cwd(), ...(scope !== undefined ? { scope } : {}) }
}

/** When a skill directory came to exist — the only install time an
 *  engine-native row has, since lucky never wrote it. 0 when there is nothing
 *  to stat, which the surfaces render as no date rather than as the epoch. */
async function directoryMtime(path: string): Promise<number> {
  if (!path) return 0
  try {
    return (await stat(path)).mtimeMs
  } catch {
    return 0
  }
}

// ── Native row cache ────────────────────────────────────────────
// The registry list walks every contribution's directory for its mtime, and
// the Skills panel re-reads on every unrelated skill event. A disk snapshot
// makes the first open after a restart answer immediately while the live walk
// refreshes behind it.

let nativeSkillsCache: { at: number; rows: AgentSkillRow[] } | null = null
let nativeSkillsInflight: Promise<AgentSkillRow[] | null> | null = null
let nativeSkillsDiskLoaded = false
const NATIVE_SKILLS_TTL_MS = 5 * 60_000
const NATIVE_SKILLS_FILE = join(getLuckyDir(), 'cache', 'skills-native.json')

async function readNativeSkillsDisk(): Promise<AgentSkillRow[] | null> {
  try {
    return JSON.parse(await readFile(NATIVE_SKILLS_FILE, 'utf-8')) as AgentSkillRow[]
  } catch {
    return null
  }
}

async function writeNativeSkillsDisk(rows: AgentSkillRow[]): Promise<void> {
  try {
    await mkdir(dirname(NATIVE_SKILLS_FILE), { recursive: true })
    await writeFile(NATIVE_SKILLS_FILE, JSON.stringify(rows), 'utf-8')
  } catch (e) {
    log.debug({ err: errorMessage(e) }, 'native skill cache write failed')
  }
}

/** The engine-native share of the merged catalog, cached briefly. */
async function nativeSkills(load: () => Promise<AgentSkillRow[] | null>): Promise<AgentSkillRow[]> {
  if (nativeSkillsCache !== null && Date.now() - nativeSkillsCache.at < NATIVE_SKILLS_TTL_MS) {
    return nativeSkillsCache.rows
  }
  // Stale-while-revalidate: a cached row set (memory or the disk snapshot)
  // answers immediately; the registry walk refreshes behind it.
  if (nativeSkillsCache !== null) {
    void refreshNativeSkills(load)
    return nativeSkillsCache.rows
  }
  if (!nativeSkillsDiskLoaded) {
    nativeSkillsDiskLoaded = true
    const disk = await readNativeSkillsDisk()
    if (disk !== null) {
      nativeSkillsCache = { at: 0, rows: disk }
      void refreshNativeSkills(load)
      return disk
    }
  }
  return refreshNativeSkills(load)
}

async function refreshNativeSkills(load: () => Promise<AgentSkillRow[] | null>): Promise<AgentSkillRow[]> {
  if (nativeSkillsInflight !== null) {
    return (await nativeSkillsInflight) ?? nativeSkillsCache?.rows ?? []
  }
  nativeSkillsInflight = load()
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

/** Lucky's own rows in the contract shape: every body under the user root is
 *  written by `@lucky/skill`, so the row is managed, carries its parsed body
 *  for the list view, and mirrors the skill's frontmatter switch. */
async function localRows(): Promise<AgentSkillRow[]> {
  return (await listLocalSkills()).map(s => ({
    name: s.name,
    description: s.description,
    source: s.source,
    provider: 'lucky',
    origin: 'user',
    path: s.path,
    enabled: s.enabled,
    managed: true,
    installedAt: s.installedAt,
    invocation: { modelInvocable: s.enabled, userInvocable: s.enabled },
    body: s.body,
  }))
}

class DshSkillStore extends Service implements AgentSkillStoreService {
  constructor(ctx: Context) {
    super(ctx, 'skillStore')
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
    const local = await localRows()
    const names = new Set(local.map(r => r.name))
    const native = await nativeSkills(() => this.nativeRows(options?.cwd))
    return [...local, ...native.filter(r => !names.has(r.name))]
  }

  async get(name: string, options?: { cwd?: string }): Promise<AgentSkillDefinition | undefined> {
    const local = await getLocalSkill(name)
    if (local) {
      return {
        name: local.name,
        description: local.description,
        source: local.source,
        provider: 'lucky',
        origin: 'user',
        path: local.path,
        enabled: local.enabled,
        managed: true,
        installedAt: local.installedAt,
        invocation: { modelInvocable: local.enabled, userInvocable: local.enabled },
        body: local.body,
        content: local.body,
      }
    }
    return this.nativeGet(name, options?.cwd)
  }

  async install(
    name: string,
    files: Array<{ path: string; contents: string }>,
    source?: string,
  ): Promise<void> {
    const refused = await writeSkillBundle(name, files, source ?? 'local')
    if (refused) throw new Error(refused)
  }

  async remove(name: string): Promise<void> {
    const r = await uninstall(name)
    if (!r.ok) throw new Error(r.error ?? `Skill "${name}" not installed.`)
  }

  setEnabled(name: string, enabled: boolean): Promise<void> {
    return setDisabled(name, enabled)
  }

  /** The registry's own invalidation event; the native snapshot mirrors that
   *  catalog, so it is dropped before the caller's listener runs. */
  watch(listener: () => void): () => void {
    const events = this.ctx as unknown as { on(event: string, callback: () => void): () => void }
    return events.on('skills/change', () => {
      nativeSkillsCache = null
      listener()
    })
  }

  /** The engine-native rows (registry up only): every entry whose body is NOT
   *  owned by lucky's filesystem root — ~/.agents/skills, project dirs,
   *  bundled/runtime contributions. Lucky-owned entries are served from the
   *  local scan, which wins name collisions. */
  private async nativeRows(cwd?: string): Promise<AgentSkillRow[] | null> {
    const view = await this.registry()
    if (!view) return null
    try {
      const names = new Set((await listLocalSkills()).map(s => s.name))
      const listed = await view.reg.list(viewOptions(view.scope, cwd))
      return await Promise.all(
        listed
          .filter(s => s.provider !== 'lucky' && !names.has(s.name))
          .map(async (s) => {
            const dir = s.resourceBase?.kind === 'directory' ? (s.resourceBase.path ?? '') : ''
            return {
              name: s.name,
              description: s.description,
              source: s.source,
              provider: s.provider,
              origin: s.source,
              path: dir,
              enabled: s.invocation?.modelInvocable !== false && s.invocation?.userInvocable !== false,
              managed: false,
              installedAt: await directoryMtime(dir),
              invocation: s.invocation,
              body: '',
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

  /** One engine-native body (undefined when the name belongs to the lucky
   *  store or the registry is unavailable). */
  private async nativeGet(name: string, cwd?: string): Promise<AgentSkillDefinition | undefined> {
    if (await exists(name)) return undefined
    const view = await this.registry()
    if (!view) return undefined
    try {
      const options = viewOptions(view.scope, cwd)
      const skill = await view.reg.get(name, options)
      if (skill === undefined) return undefined
      const listed = (await view.reg.list(options)).find(e => e.name === name)
      const description = listed?.description ?? firstMarkdownLine(skill.content)
      const dir = skill.resourceBase?.kind === 'directory'
        ? (skill.resourceBase.path ?? '')
        : (skill.path ?? '')
      return {
        name: skill.name,
        description,
        source: listed?.source ?? '',
        provider: listed?.provider ?? 'dsh',
        origin: listed?.source ?? '',
        path: dir,
        enabled: listed?.invocation?.modelInvocable !== false && listed?.invocation?.userInvocable !== false,
        managed: false,
        installedAt: await directoryMtime(dir),
        invocation: listed?.invocation,
        content: skill.content,
      }
    } catch (e) {
      log.warn({ skill: name, err: errorMessage(e) }, 'registry skill load failed')
      return undefined
    } finally {
      await view.lease?.[Symbol.asyncDispose]?.()
    }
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
  ctx.effect(() => {
    new DshSkillStore(ctx)
    return () => {}
  }, 'lucky-skill.apply()')
}
