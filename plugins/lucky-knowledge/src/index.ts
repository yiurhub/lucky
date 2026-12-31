/**
 * Lucky-knowledge plugin — injects the session's character knowledge base into
 * the dsh prompt. The base is lucky's own (plain files under
 * `~/.lucky/knowledge/<charId>/`) and the text comes from lucky's renderer,
 * re-read when the knowledge tree or the persona binding file changes, so an
 * edit on disk reaches the next turn with no second copy to keep in sync.
 *
 * `<charId>` is the session's persona binding, resolved the same way the
 * persona card is, so a session playing another character renders that
 * character's base. The assembly provider is synchronous, so renders come from
 * a per-session mirror: every bound session is resolved eagerly at apply, and
 * a session the mirror has not seen renders the default character's base until
 * its own render lands.
 */

import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-system-prompt'
import z from '@deepseek-ai/schemastery'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-knowledge'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt'] as const

/** Plugin configuration schema (no options — the base is lucky's own). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** Probe id that is never a session id — always resolves the default persona. */
const DEFAULT_PROBE = '__lucky_default__'
const LUCKY_ROOT = getLuckyDir()
const KNOWLEDGE_DIR = join(LUCKY_ROOT, 'knowledge')
/** Coalesce a burst of watcher events (an atomic save reports several). */
const WATCH_DEBOUNCE_MS = 150

/** config.json and the temp names its atomic write uses — the rest of the
 *  lucky home (usage.db and its WAL) must not trigger a knowledge read. */
function isConfigFile(name: string | Buffer | null): boolean {
  if (name === null) return true
  const s = name.toString()
  return s === 'config.json' || s.startsWith('config.json.')
}

/** Rendered `<knowledge>` block per session id; `fallback` answers a
 *  deployment-level assembly, which carries no session. */
const blocks = new Map<string, string>()
let fallback = ''

type Modules = {
  knowledge: typeof import('@lucky/memory')
  persona: typeof import('@lucky/persona')
}
/** lucky's knowledge renderer and its session→persona resolver, resolved from
 *  lucky's own install, which the host mounts for the plugin closure. */
let modules: Modules | undefined
async function load(): Promise<Modules> {
  modules ??= {
    knowledge: await import('@lucky/memory'),
    persona: await import('@lucky/persona'),
  }
  return modules
}

/** The assembling agent's session id — dsh's agent loop sets `agent` on every
 *  agent-scoped assembly. Empty for a deployment-level assembly. */
function sidOf(context: AssembleContext): string {
  const id = (context as { agent?: { id?: unknown } }).agent?.id
  return typeof id === 'string' ? id : ''
}

/** Render one session's block and store it. A failed render keeps whatever the
 *  assembly already has rather than blanking a base the user can still edit. */
async function fill(sid: string): Promise<void> {
  try {
    const { knowledge, persona } = await load()
    blocks.set(sid, await knowledge.loadKnowledgeContext((await persona.getSessionPersona(sid)).id))
  } catch {
    /* keep the block the assembly has */
  }
}

/** The synchronous view the assembly reads: the session's block, the default
 *  base until an unseen session's own render lands, the default for no session. */
function blockFor(sid: string): string {
  const cached = blocks.get(sid)
  if (cached !== undefined) return cached
  blocks.set(sid, fallback)
  if (sid !== '') void fill(sid)
  return fallback
}

/** Re-render every bound session's block, plus the default one. */
async function refresh(ctx: Context, alive: () => boolean): Promise<void> {
  try {
    const { knowledge, persona } = await load()
    const next = new Map<string, string>()
    for (const sid of Object.keys(await persona.listPersonaBindings())) {
      next.set(sid, await knowledge.loadKnowledgeContext((await persona.getSessionPersona(sid)).id))
    }
    const fallbackNext = await knowledge.loadKnowledgeContext((await persona.getSessionPersona(DEFAULT_PROBE)).id)
    if (!alive()) return
    blocks.clear()
    for (const [sid, text] of next) blocks.set(sid, text)
    fallback = fallbackNext
  } catch (e) {
    ctx.logger.warn(`lucky-knowledge: knowledge read failed: ${String(e)}`)
  }
}

/** Plugin apply function — publishes the refreshed text as a context section. */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let disposed = false
    const alive = (): boolean => !disposed
    void refresh(ctx, alive)
    let debounce: NodeJS.Timeout | undefined
    const schedule = (): void => {
      if (disposed) return
      if (debounce !== undefined) clearTimeout(debounce)
      debounce = setTimeout(() => {
        debounce = undefined
        void refresh(ctx, alive)
      }, WATCH_DEBOUNCE_MS)
      debounce.unref()
    }
    const watchers: FSWatcher[] = []
    const addWatch = (path: string, recursive: boolean, filter?: (name: string | Buffer | null) => boolean): void => {
      try {
        const watcher = watch(path, { recursive, persistent: false }, (_event, name) => {
          if (filter === undefined || filter(name)) schedule()
        })
        watcher.on('error', (e) => {
          ctx.logger.warn(`lucky-knowledge: watch failed (${path}): ${String(e)}`)
          watcher.close()
        })
        watchers.push(watcher)
      } catch (e) {
        ctx.logger.warn(`lucky-knowledge: watch failed (${path}): ${String(e)}`)
      }
    }
    try {
      mkdirSync(KNOWLEDGE_DIR, { recursive: true })
      addWatch(KNOWLEDGE_DIR, true)
      // Binding switches live in config.json's personas map; watch the
      // directory (atomic writes report temp names, which the filter allows).
      addWatch(LUCKY_ROOT, false, isConfigFile)
    } catch (e) {
      ctx.logger.warn(`lucky-knowledge: watch setup failed: ${String(e)}`)
    }
    const dispose = ctx.systemPrompt.context({
      name: 'lucky:knowledge',
      order: 118,
      text: context => blockFor(sidOf(context)),
      // Facts and curated notes are user data, never prompt templates.
      interpolate: false,
    })
    return () => {
      disposed = true
      if (debounce !== undefined) clearTimeout(debounce)
      for (const w of watchers) w.close()
      dispose()
    }
  }, 'lucky-knowledge.apply()')
}
