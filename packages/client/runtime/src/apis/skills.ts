// Skills API — the installed catalog, hub search/install, and per-skill detail
// straight over dsh's Remote gateway (the skillStore service on the host tree).
import type { BackendEnvelope, RegistryHit, RegistrySource, SearchSourceError, SkillPreview } from '@lucky/contracts/types.js'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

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
  const r = await invokeOrNull<{ skills: Skill[] }>('skillStore.listSkills')
  return r?.skills ?? []
}

/** Aggregated search across every enabled skills.sh-compatible source. */
export async function searchSkills(q: string): Promise<{ results: RegistryHit[]; errors?: SearchSourceError[] } | null> {
  return invokeOrNull('skillStore.search', { q })
}

export function installSkill(body: { source: string; registryId?: string }) {
  return invokeEnvelope<{ results: unknown[] }>('skillStore.installSkill', body)
}

export function uninstallSkill(name: string) {
  return invokeEnvelope<{ ok: boolean }>('skillStore.uninstallSkill', { name })
}

/** Toggle a skill's enabled state. Persisted in the skill's own SKILL.md
 *  frontmatter (dsh's `disable-model-invocation`); idempotent. */
export function toggleSkill(name: string, enabled: boolean) {
  return invokeEnvelope<{ ok: boolean }>('skillStore.toggleSkill', { name, enabled })
}

export async function readSkill(name: string): Promise<{ skill: SkillDetail } | null> {
  return invokeOrNull('skillStore.skillDetail', { name })
}

/** Effective skill install sources — enabled built-ins + custom. */
export async function skillSources(): Promise<RegistrySource[]> {
  const r = await invokeOrNull<{ sources: RegistrySource[] }>('skillStore.sources')
  return r?.sources ?? []
}

/** Pre-install preview of a hub skill — files + parsed SKILL.md, no writes. */
export function previewSkill(id: string, registryId?: string): Promise<BackendEnvelope<SkillPreview>> {
  return invokeEnvelope<{ preview: SkillPreview }>('skillStore.preview', { id, registryId }).then(r =>
    r.ok ? { ok: true, data: r.data.preview } : r,
  )
}
