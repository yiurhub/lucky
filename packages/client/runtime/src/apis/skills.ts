// Skills API — the installed catalog, hub search/install, and per-skill detail
// straight over dsh's Remote gateway (the skillStore service on the host tree).
import type { BackendEnvelope, RegistryHit, RegistrySource, SearchSourceError, SkillPreview } from '@lucky/contracts/types.js'
import { invoke, invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

/** Where a managed skill was fetched from — the update check re-fetches it. */
export interface SkillOrigin {
  id: string
  registryId?: string
}

/** Synthesize an upstream origin for legacy rows that carry only an
 *  `owner/repo` source plus the skill name; explicit `upstream` wins. Anything
 *  not exactly two clean path segments yields undefined. */
export function deriveSkillUpstream(skill: { name: string; source: string; upstream?: SkillOrigin }): SkillOrigin | undefined {
  if (skill.upstream?.id) return skill.upstream
  const name = skill.name
  if (!name || name === '.' || name === '..') return undefined
  if (/[\\/:\x00-\x20]/.test(name) || name !== name.trim() || name.endsWith('.')) return undefined
  const parts = skill.source.split('/')
  if (parts.length !== 2) return undefined
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return undefined
    if (/[\\:\x00-\x20]/.test(part)) return undefined
    if (part !== part.trim() || part.endsWith('.')) return undefined
  }
  return { id: `${skill.source}/${name}` }
}

/** One installed skill row. `enabled` is absent on a dsh-native row — the panel
 *  reads absent as enabled. */
export interface Skill {
  name: string
  description: string
  source: string
  installedAt: number
  enabled?: boolean
  invocation?: { modelInvocable: boolean; userInvocable: boolean }
  managed?: boolean
  provider?: string
  upstream?: SkillOrigin
}

/** One skill's update-check result. */
export interface SkillUpdateStatus {
  name: string
  updateAvailable: boolean
  error?: string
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

/** Compare installed skills against their recorded upstream. `force` bypasses
 *  the backend's short-lived cache; a transport failure rejects so callers can
 *  surface it instead of mistaking it for "no updates". */
export async function checkSkillUpdates(names: string[], force = false): Promise<Partial<Record<string, SkillUpdateStatus>>> {
  const r = await invoke<{ updates: SkillUpdateStatus[] }>('skillStore.checkUpdates', {
    names,
    ...(force ? { force: true } : {}),
  })
  const out: Record<string, SkillUpdateStatus> = {}
  for (const update of r.updates) out[update.name] = update
  return out
}

/** Replace an installed skill's files from its recorded upstream source. */
export function updateSkill(name: string) {
  return invokeEnvelope<{ ok: boolean }>('skillStore.updateSkill', { name })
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
