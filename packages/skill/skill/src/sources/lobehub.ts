/** LobeHub agent marketplace adapter .
 *  Index: GET https://chat-agents.lobehub.com/index.json (cached 1 h).
 *  Per-agent: GET https://chat-agents.lobehub.com/{agent_id}.json.
 *  Converts each agent JSON (a system-prompt template) to a SKILL.md on the
 *  fly — no support files, bundle is just {SKILL.md}. */
import { stringify as stringifyYaml } from 'yaml'
import type { SkillSourceAdapter } from './types.js'
import type { RegistryHit } from '@lucky/registry'

const TIMEOUT_MS = 30_000

interface LobeAgent {
  identifier: string
  meta?: { title?: string; description?: string; tags?: string[] }
  systemRole?: string
  config?: { systemRole?: string }
}

interface LobeIndexEntry {
  identifier: string
  meta?: { title?: string; description?: string; tags?: string[] }
}
interface LobeIndex {
  agents?: LobeIndexEntry[]
  schemaVersion?: number
}

async function httpGet<T>(url: string): Promise<T> {
  const c = new AbortController()
  const t = setTimeout(() => { c.abort() }, TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: c.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(t)
  }
}

function convertToSkillMd(agent: LobeAgent): string {
  const meta: Record<string, unknown> = {
    name: agent.meta?.title ?? agent.identifier,
    description: agent.meta?.description ?? '',
  }
  const tags = (agent.meta?.tags ?? []).filter(Boolean)
  if (tags.length > 0) meta.tags = tags
  const body = agent.config?.systemRole ?? agent.systemRole ?? ''
  return `---\n${stringifyYaml(meta)}---\n\n${body}`
}

export const lobehubAdapter: SkillSourceAdapter = {
  async search(src, q) {
    const query = q.trim().toLowerCase()
    if (query.length < 2) return []
    try {
      const resp = await httpGet<LobeIndex>(`${src.baseUrl}/index.json`)
      const index = resp.agents ?? []
      return index
        .filter((e) => {
          const text = `${e.meta?.title ?? ''} ${e.meta?.description ?? ''} ${e.identifier}`.toLowerCase()
          return text.includes(query)
        })
        .map((e): RegistryHit => ({
          id: `lobehub/${e.identifier}`,
          identifier: `lobehub/${e.identifier}`,
          registryId: src.id,
          name: e.meta?.title ?? e.identifier,
          description: e.meta?.description,
          source: 'lobehub',
          trust: 'community',
        }))
    } catch {
      return []
    }
  },

  async fetch(id) {
    const agentId = id.replace(/^lobehub\//, '')
    const agent = await httpGet<LobeAgent>(`https://chat-agents.lobehub.com/${agentId}.json`)
    const skillMd = convertToSkillMd(agent)
    return { files: [{ path: 'SKILL.md', contents: skillMd }], source: 'lobehub' }
  },
}
