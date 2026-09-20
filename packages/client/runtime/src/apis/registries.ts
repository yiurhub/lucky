// Registries API — the unified install-source list (skills + MCP) over
// /api/v1/registries, with the backend's adapter catalog in the same read.
import type { AdapterMeta, BackendEnvelope, ManageableSource } from '@lucky/contracts/types.js'
import { restEnvelope, restWrite } from './rest'

/** Every install source with its enabled flag, plus the adapter catalog the
 *  manage-sources modal's dropdown reads. */
export function registryCatalog(): Promise<BackendEnvelope<{ sources: ManageableSource[]; adapters: AdapterMeta[] }>> {
  return restEnvelope('/api/v1/registries')
}

/** Replace the user's overrides; returns the refreshed list. */
export async function setRegistries(sources: ManageableSource[]): Promise<ManageableSource[] | null> {
  const r = await restWrite<{ sources: ManageableSource[] }>('PUT', '/api/v1/registries', { sources })
  return r.ok ? r.data.sources : null
}
