// Skills API — the installed catalog, hub search/install, and per-skill detail
// over /api/v1/skills.
import type { BackendEnvelope, RegistryHit, RegistrySource, SkillPreview } from '@lucky/contracts/types.js'
import { restEnvelope, restGet, restWrite } from './rest'

/** One installed skill row. `enabled` is absent on a dsh-native row — the panel
 *  reads absent as enabled. */
export interface Skill {
  name: string
  description: string
  source: string
  installedAt: number
  enabled?: boolean
  invocation?: { modelInvocable: boolean; userInvocable: boolean }
}

/** One skill's full record — the detail modal's payload. */
export interface SkillDetail {
  name: string
  description: string
  source: string
  installedAt: number
  body: string
  path: string
  properties: Record<string, unknown>
}

export async function listSkills(): Promise<Skill[]> {
  const r = await restGet<{ skills: Skill[] }>('/api/v1/skills')
  return r?.skills ?? []
}

/** Aggregated search across every enabled skills.sh-compatible source. */
export async function searchSkills(q: string): Promise<{ results: RegistryHit[]; error?: string } | null> {
  return restGet(`/api/v1/skills/search?q=${encodeURIComponent(q)}`)
}

export function installSkill(body: { source: string; registryId?: string }) {
  return restWrite<{ results: unknown[] }>('POST', '/api/v1/skills/install', body)
}

export function uninstallSkill(name: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/skills/${encodeURIComponent(name)}`)
}

/** Toggle a skill's enabled state. Persisted in the skill's own SKILL.md
 *  frontmatter (dsh's `disable-model-invocation`); idempotent. */
export function toggleSkill(name: string, enabled: boolean) {
  return restWrite<{ ok: boolean }>('POST', `/api/v1/skills/${encodeURIComponent(name)}/toggle`, { enabled })
}

export async function readSkill(name: string): Promise<{ skill: SkillDetail } | null> {
  return restGet(`/api/v1/skills/${encodeURIComponent(name)}`)
}

/** Effective skill install sources — enabled built-ins + custom. */
export async function skillSources(): Promise<RegistrySource[]> {
  const r = await restGet<{ sources: RegistrySource[] }>('/api/v1/skills/sources')
  return r?.sources ?? []
}

/** Pre-install preview of a hub skill — files + parsed SKILL.md, no writes. */
export function previewSkill(id: string, registryId?: string): Promise<BackendEnvelope<SkillPreview>> {
  const params = new URLSearchParams({ id })
  if (registryId) params.set('registryId', registryId)
  return restEnvelope<{ preview: SkillPreview }>(`/api/v1/skills/preview?${params.toString()}`).then(r =>
    r.ok ? { ok: true, data: r.data.preview } : r,
  )
}
