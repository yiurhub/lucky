/** Persisted agent registry — the durable backing store behind
 *  `src/agents/registry.ts` (which stays an in-memory Map for the
 *  run-time concerns: status flips, pending approvals, etc.).
 *
 *  One file per agent at `~/.lucky/agents/<name>.json`; mirrors the
 *  `~/.lucky/characters/<id>/persona.json` shape and the shared atomic
 *  writer, whose rename retry survives the transient Windows lock. Loaded once on boot, then read
 *  exclusively through the registry; persistence only fires on the
 *  user-initiated POST/DELETE paths.
 *
 *  What does NOT belong here: the runtime-only `status` /
 *  `pendingApproval` / `pendingCommand` / `createdAt` / `lastActiveAt`
 *  fields. Those are recomputed by `registerAgent` on load.
 *
 *  `main` is never persisted — it's hard-coded in bootstrap.
 */

import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import { atomicWriteJson } from '@lucky/settings/engine.js'
import type { SessionConfig } from '@lucky/session'

/** One session record through the engine's console seam; undefined while the
 *  engine is down (boot-time hydration then falls back to the def's own
 *  fields, exactly as an unreadable session does). */
async function sessionRecord(sessionId: string): Promise<SessionConfig | undefined> {
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    const record = await (await getAgentContext()).sessionConsole.get(sessionId) as { config?: SessionConfig } | null
    return record?.config
  } catch {
    return undefined
  }
}

/** Best-effort conversation-property write through the same seam. */
async function patchSessionRecord(sessionId: string, patch: Partial<SessionConfig>): Promise<void> {
  try {
    const { getAgentContext } = await import('@lucky/agent-runtime')
    await (await getAgentContext()).sessionConsole.patch(sessionId, patch)
  } catch {
    /* a failed write just re-migrates on the next load */
  }
}

export interface AgentDef {
  name: string
  sessionId: string
  parentName?: string
  description: string
  /** Custom-agent enable toggle. Default true. */
  enabled?: boolean
  // Legacy: conversation-side fields were persisted here before the session-facade
  // move. Read-only — hydrateAgentFromDef migrates them into the facade once,
  // then never reads them again (writeAgent never emits them).
  model?: string
  /** Conversation type — 'lucky' (default). Legacy 'aionrs'/'acp' values
   *  are normalized to 'lucky' on read. */
  type?: 'lucky'
  /** CLI spawn spec for conversations (command/args/env/cwd). */
  cli?: { command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
  /** Project/group label. */
  group?: string
  customTitle?: string
  pinned?: boolean
  pinOrder?: number
  sortOrder?: number
}
// Conversation-side fields do NOT live here anymore — the session facade is the
// conversation entity, so type / cli / group / model / title / pinned /
// pinOrder / sortOrder / cwd are read+written through src/services/session/.
// Only agent identity (name / sessionId binding / parentName / description /
// enabled) persists in the def file.

const AGENTS_DIR = join(getLuckyDir(), 'agents')
let loaded = false

/** Hydrate a persisted def into registry-ready fields. Conversation-side
 *  fields hydrate from the SESSION file; legacy values on pre-move def files
 *  migrate into the session facade once (never overwriting a session value, and
 *  only when the session exists). When the session is missing, legacy def
 *  values are used as a fallback so the agent still registers. */
export async function hydrateAgentFromDef(def: AgentDef, light?: SessionConfig): Promise<{
  name: string
  sessionId: string
  parentName?: string
  description: string
  type?: 'lucky'
  cli?: AgentDef['cli']
  group?: string
  enabled?: boolean
  customTitle?: string
  pinned?: boolean
  pinOrder?: number
  sortOrder?: number
}> {
  const cfg = light ?? await sessionRecord(def.sessionId)
  // Session missing (deleted dir, orphaned def) — fall back to the def's own
  // values so the agent still registers; there is nothing to migrate into.
  if (!cfg) {
    return {
      name: def.name,
      sessionId: def.sessionId,
      parentName: def.parentName,
      description: def.description,
      type: def.type,
      cli: def.cli,
      group: def.group,
      enabled: def.enabled,
      customTitle: def.customTitle,
      pinned: def.pinned,
      pinOrder: def.pinOrder,
      sortOrder: def.sortOrder,
    }
  }
  const migrate: Partial<SessionConfig> = {}
  if (def.customTitle && cfg.title === undefined) migrate.title = def.customTitle
  if (def.pinned !== undefined && cfg.pinned === undefined) migrate.pinned = def.pinned
  if (def.pinOrder !== undefined && cfg.pinOrder === undefined) migrate.pinOrder = def.pinOrder
  if (def.sortOrder !== undefined && cfg.sortOrder === undefined) migrate.sortOrder = def.sortOrder
  if (def.type !== undefined && cfg.type === undefined) migrate.type = def.type
  if (def.cli !== undefined && cfg.cli === undefined) migrate.cli = def.cli
  if (def.group !== undefined && cfg.group === undefined) migrate.group = def.group
  if (def.model && !cfg.model) migrate.model = def.model
  if (Object.keys(migrate).length > 0 && light === undefined) {
    // Best-effort — a failed write just re-migrates on the next load.
    await patchSessionRecord(def.sessionId, migrate)
  }
  const s = { ...cfg, ...migrate }
  return {
    name: def.name,
    sessionId: def.sessionId,
    parentName: def.parentName,
    description: def.description,
    type: s.type,
    cli: s.cli,
    group: s.group,
    enabled: def.enabled,
    customTitle: s.title,
    pinned: s.pinned,
    pinOrder: s.pinOrder,
    sortOrder: s.sortOrder,
  }
}

export async function writeAgent(def: AgentDef): Promise<void> {
  await mkdir(AGENTS_DIR, { recursive: true })
  atomicWriteJson(join(AGENTS_DIR, `${def.name}.json`), def)
}

export async function deleteAgentFile(name: string): Promise<void> {
  const target = join(AGENTS_DIR, `${name}.json`)
  await unlink(target).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  })
}

/** Read every persisted agent definition. Result shape is the wire shape
 *  that POST /agents accepts (no runtime fields). Cached until
 *  `invalidateAgentStore()` fires (POST/DELETE/Bootstrap miss). The
 *  directory is NOT pre-created here — a fresh install that has never
 *  registered a custom agent should not see `~/.lucky/agents/` appear on
 *  disk. The directory materializes the first time `writeAgent` runs. */
let cache: { mtimeMs: number; entries: AgentDef[] } | null = null

export async function listAgentDefs(): Promise<AgentDef[]> {
  let dirStat: Awaited<ReturnType<typeof stat>>
  try {
    dirStat = await stat(AGENTS_DIR)
  } catch {
    return cache?.entries ?? []
  }
  if (cache && cache.mtimeMs === dirStat.mtimeMs) return cache.entries
  const out: AgentDef[] = []
  try {
    const dirs = await readdir(AGENTS_DIR, { withFileTypes: true })
    for (const d of dirs) {
      if (!d.isFile() || !d.name.endsWith('.json')) continue
      try {
        const raw = await readFile(join(AGENTS_DIR, d.name), 'utf-8')
        out.push(JSON.parse(raw) as AgentDef)
      } catch {
        /* skip corrupted */
      }
    }
  } catch {
    /* no dir yet */
  }
  cache = { mtimeMs: dirStat.mtimeMs, entries: out }
  return out
}

export function invalidateAgentStore(): void {
  cache = null
  loaded = false
}

/** Tracks whether the boot-time loader has run this process, so the
 *  GET /agents route can lazy-load on first hit without re-scanning. */
export function markLoaded(): void {
  loaded = true
}
export function isLoaded(): boolean {
  return loaded
}
