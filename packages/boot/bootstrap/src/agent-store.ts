/** Persisted agent registry — the durable backing store behind
 *  `src/agents/registry.ts` (the in-memory Map of live conversations).
 *
 *  One file per agent at `~/.lucky/agents/<name>.json`. The def carries only
 *  agent identity (name / sessionId binding / parentName / description);
 *  conversation-side fields (title, cwd, model, persona) live in the dsh
 *  session store and are read through the engine's session console. */

import { mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import { atomicWriteJson } from '@lucky/settings/engine.js'

export interface AgentDef {
  name: string
  sessionId: string
  parentName?: string
  description: string
}

const AGENTS_DIR = join(getLuckyDir(), 'agents')

/** An agent name is one path segment — it becomes an agent file's basename. */
export function isSafeAgentName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name)) return false
  return name === name.trim() && !name.endsWith('.')
}

export async function writeAgent(def: AgentDef): Promise<void> {
  if (!isSafeAgentName(def.name)) throw new Error(`invalid agent name "${def.name}"`)
  await mkdir(AGENTS_DIR, { recursive: true })
  atomicWriteJson(join(AGENTS_DIR, `${def.name}.json`), def)
}

export async function deleteAgentFile(name: string): Promise<void> {
  if (!isSafeAgentName(name)) throw new Error(`invalid agent name "${name}"`)
  const target = join(AGENTS_DIR, `${name}.json`)
  await unlink(target).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  })
}

/** Read every persisted agent definition. Result shape is the wire shape
 *  that POST /agents accepts (no runtime fields). Cached until the directory's
 *  mtime moves. The directory is NOT pre-created here — it materializes the
 *  first time `writeAgent` runs. */
let cache: { mtimeMs: number; entries: AgentDef[] } | null = null

export async function listAgentDefs(): Promise<AgentDef[]> {
  let dirStat: Awaited<ReturnType<typeof stat>>
  try {
    dirStat = await stat(AGENTS_DIR)
  } catch {
    return cache?.entries ?? []
  }
  if (cache && cache.mtimeMs === dirStat.mtimeMs) return cache.entries
  try {
    const dirs = (await readdir(AGENTS_DIR, { withFileTypes: true }))
      .filter(d => d.isFile() && d.name.endsWith('.json'))
    const out = (await Promise.all(dirs.map(async (d) => {
      try {
        return JSON.parse(await readFile(join(AGENTS_DIR, d.name), 'utf-8')) as AgentDef
      } catch {
        return null
      }
    }))).filter((def): def is AgentDef => def !== null)
    cache = { mtimeMs: dirStat.mtimeMs, entries: out }
    return out
  } catch {
    /* no dir yet */
    return []
  }
}
